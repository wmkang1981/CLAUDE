// 🤖 쿠팡 링크 자동 점검
// 매시간 조금씩(한 번에 10개) 쿠팡 상품 링크가 살아있는지 쿠팡 파트너스 API로 확인해요.
// - 쿠팡 API는 너무 자주 부르면 계정이 정지될 수 있어서, 1시간에 최대 20번만 불러요.
// - Cloudflare 무료 요금제는 한 번 실행할 때 외부 요청을 50번까지만 할 수 있어서, 조금씩 나눠서 해요.
// - 품절(재고 없음)은 알 수 없고, "판매가 끝나 내려간 상품"만 잡아낼 수 있어요.
import type { Env } from './db';
import { CoupangApiError, deeplink, resolveProductUrl } from './coupang';

const PER_RUN = 10; // 한 번에 점검할 상품 수
const RECHECK_MS = 20 * 60 * 60 * 1000; // 같은 상품은 20시간 뒤에 다시 점검
const MAX_FETCH = 30; // 한 번 실행에 쓰는 외부 요청 수 (D1 저장소 요청 몫을 남겨 둬요)
const HOURLY_API_LIMIT = 20; // 쿠팡 API 1시간 최대 호출 수 (정지 기준으로 알려진 30번보다 넉넉히 적게)
const MANUAL_COOLDOWN_MS = 2 * 60 * 1000; // "지금 점검" 버튼 연속 누름 막기
const STATE_KEY = '_autocheck';

export type AutoStatus = 'alive' | 'dead' | 'unknown';

export type AutoSummary = {
  at: number;
  trigger: 'cron' | 'manual';
  checked: number;
  alive: number;
  dead: number;
  unknown: number;
  remaining: number;
  apiCalls: number;
  error?: string;
};

export type AutoState = {
  lastRunAt?: number;
  lastSummary?: AutoSummary;
  calls?: number[]; // 최근 1시간 쿠팡 API 호출 시각
  lastError?: string;
  lastErrorAt?: number;
};

export const hasCoupangKeys = (env: Env) => !!(env.COUPANG_ACCESS_KEY && env.COUPANG_SECRET_KEY);

export async function readAutoState(db: D1Database): Promise<AutoState> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(STATE_KEY).first<{ value: string }>();
  try {
    return row ? (JSON.parse(row.value) as AutoState) : {};
  } catch {
    return {};
  }
}

function saveState(db: D1Database, s: AutoState) {
  return db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(STATE_KEY, JSON.stringify(s));
}

const DUE_WHERE = "store = 'coupang' AND link <> '' AND (auto_checked_at IS NULL OR auto_checked_at < ?)";

export async function countDue(db: D1Database, now = Date.now()): Promise<number> {
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM products WHERE ${DUE_WHERE}`).bind(now - RECHECK_MS).first<{ n: number }>();
  return r?.n ?? 0;
}

const productId = (url: string) => url.match(/\/vp\/products\/(\d+)/)?.[1] ?? url;

const NOTE: Record<AutoStatus, string> = {
  alive: '쿠팡 API: 링크 정상 (품절인지는 알 수 없어요)',
  dead: '쿠팡 API: 상품 주소 변환 실패 → 판매가 끝났거나 내려간 상품일 수 있어요',
  unknown: '상품 주소를 알아내지 못해서 확인하지 못했어요',
};

export class CooldownError extends Error {}

export async function runAutoCheck(env: Env, trigger: 'cron' | 'manual'): Promise<AutoSummary | null> {
  if (!hasCoupangKeys(env)) return null;
  const db = env.DB;
  const now = Date.now();
  const state = await readAutoState(db);
  const calls = (state.calls ?? []).filter((t) => t > now - 60 * 60 * 1000);

  if (trigger === 'manual' && state.lastRunAt && now - state.lastRunAt < MANUAL_COOLDOWN_MS)
    throw new CooldownError('방금 점검했어요. 2분 뒤에 다시 눌러주세요.');

  const { results: rows } = await db
    .prepare(`SELECT id, link, link_origin FROM products WHERE ${DUE_WHERE} ORDER BY COALESCE(auto_checked_at, 0) ASC LIMIT ?`)
    .bind(now - RECHECK_MS, PER_RUN)
    .all<{ id: string; link: string; link_origin: string | null }>();

  const summary: AutoSummary = { at: now, trigger, checked: 0, alive: 0, dead: 0, unknown: 0, remaining: 0, apiCalls: 0 };
  if (!rows.length) {
    // 할 일이 없으면 저장도 안 해요 (매시간 쓸데없는 기록 줄이기). 버튼으로 누른 경우만 기록
    if (trigger === 'manual') await saveState(db, { ...state, calls, lastRunAt: now, lastSummary: summary }).run();
    return summary;
  }
  if (calls.length >= HOURLY_API_LIMIT) {
    summary.remaining = await countDue(db, now);
    summary.error = '최근 1시간 동안 쿠팡 API를 많이 불러서 잠시 쉬어요. 다음 시간에 이어서 해요.';
    await saveState(db, { ...state, calls, lastRunAt: now, lastSummary: summary }).run();
    return summary;
  }

  let fetchesLeft = MAX_FETCH;
  const useFetch = () => fetchesLeft-- > 0;

  // 1) 짧은 링크 → 상품 주소 (한 번 알아내면 저장해 두고 다음부터는 바로 써요)
  type Item = { id: string; target: string; origin: string; fromShort: boolean; status?: AutoStatus };
  const items: Item[] = [];
  for (const r of rows) {
    const origin = r.link_origin || (await resolveProductUrl(r.link, useFetch)) || '';
    items.push({ id: r.id, target: origin || r.link, origin, fromShort: !origin });
  }

  // 2) 쿠팡 딥링크 API로 확인
  const canCall = () => calls.length < HOURLY_API_LIMIT && fetchesLeft > 0;
  const call = async (urls: string[]) => {
    fetchesLeft--;
    calls.push(Date.now());
    summary.apiCalls++;
    return deeplink(urls, env.COUPANG_ACCESS_KEY!, env.COUPANG_SECRET_KEY!);
  };
  // 변환 실패: 상품 주소로 실패하면 "끊김", 짧은 링크로만 해 본 거면 "확인 못함"
  const failStatus = (it: Item): AutoStatus => (it.fromShort ? 'unknown' : 'dead');

  try {
    if (canCall()) {
      const res = await call(items.map((i) => i.target));
      if (res.ok) {
        const got = new Set(res.converted.map((c) => productId(c.originalUrl)));
        const allBack = res.converted.length === items.length;
        for (const it of items) if (allBack || got.has(productId(it.target))) it.status = 'alive';
      } else if (items.length === 1) {
        items[0].status = failStatus(items[0]);
      }
    }
    // 묶음으로 답이 확실하지 않은 상품은 하나씩 다시 확인해요
    for (const it of items) {
      if (it.status || !canCall()) continue;
      const res = await call([it.target]);
      it.status = res.ok ? 'alive' : failStatus(it);
    }
  } catch (e) {
    summary.error = e instanceof CoupangApiError ? e.message : '쿠팡 API를 부르다가 문제가 생겼어요.';
    if (!(e instanceof CoupangApiError)) console.error(e);
  }

  // 3) 결과 저장 (확인 못 한 채 남은 상품은 저장하지 않아서 다음 번에 다시 해요)
  const done = items.filter((i) => i.status);
  const stmt = db.prepare(
    "UPDATE products SET auto_status = ?, auto_checked_at = ?, auto_note = ?, link_origin = CASE WHEN ? <> '' THEN ? ELSE link_origin END WHERE id = ?",
  );
  const stmts = done.map((i) => stmt.bind(i.status!, now, NOTE[i.status!], i.origin, i.origin, i.id));
  for (const i of done) summary[i.status!]++;
  summary.checked = done.length;
  if (stmts.length) await db.batch(stmts);
  summary.remaining = await countDue(db, now);

  await saveState(db, {
    ...state,
    calls,
    lastRunAt: now,
    lastSummary: summary,
    ...(summary.error ? { lastError: summary.error, lastErrorAt: now } : {}),
  }).run();
  return summary;
}
