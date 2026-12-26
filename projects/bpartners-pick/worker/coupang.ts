// 쿠팡 파트너스 Open API (최종 승인 회원만 쓸 수 있어요)
// 열쇠(키)는 Cloudflare 비밀값 COUPANG_ACCESS_KEY / COUPANG_SECRET_KEY 에 넣어요. 코드에는 절대 적지 않아요.

const API_HOST = 'https://api-gateway.coupang.com';
const API_BASE = '/v2/providers/affiliate_open_api/apis/openapi/v1';

export class CoupangApiError extends Error {
  constructor(
    message: string,
    /** 'auth' 키 문제 · 'limit' 너무 자주 부름 · 'server' 쿠팡 서버 문제 */
    public kind: 'auth' | 'limit' | 'server',
  ) {
    super(message);
  }
}

/** 서명 시각: GMT 기준 YYMMDDTHHMMSSZ */
function signedDate(now = new Date()): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '').slice(2);
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function authorization(method: string, pathWithQuery: string, accessKey: string, secretKey: string, now = new Date()) {
  const [path, query = ''] = pathWithQuery.split('?');
  const datetime = signedDate(now);
  const signature = await hmacHex(secretKey, datetime + method + path + query);
  return `CEA algorithm=HmacSHA256, access-key=${accessKey}, signed-date=${datetime}, signature=${signature}`;
}

export type DeeplinkResult =
  | { ok: true; converted: { originalUrl: string }[] }
  | { ok: false; convertFailed: true; message: string };

/**
 * 딥링크 API: 쿠팡 주소를 파트너스 링크로 바꿔 줘요.
 * 판매가 끝나 내려간 상품은 "변환 실패"가 나와서, 링크가 살아있는지 알아보는 데 써요.
 */
export async function deeplink(urls: string[], accessKey: string, secretKey: string): Promise<DeeplinkResult> {
  const path = `${API_BASE}/deeplink`;
  const r = await fetch(API_HOST + path, {
    method: 'POST',
    headers: {
      Authorization: await authorization('POST', path, accessKey, secretKey),
      'Content-Type': 'application/json;charset=UTF-8',
    },
    body: JSON.stringify({ coupangUrls: urls }),
  });
  const data = (await r.json().catch(() => ({}))) as {
    rCode?: string;
    rMessage?: string;
    code?: string;
    message?: string;
    data?: { originalUrl?: string }[];
  };
  if (r.status === 401 || r.status === 403)
    throw new CoupangApiError('쿠팡 API 키가 맞지 않거나, API 사용이 아직 허락되지 않았어요.', 'auth');
  if (r.status === 429) throw new CoupangApiError('쿠팡 API를 너무 자주 불렀어요. 잠시 쉬었다가 다시 해요.', 'limit');
  if (!r.ok) throw new CoupangApiError(`쿠팡 서버가 답하지 않았어요 (${r.status}).`, 'server');
  // 성공처럼 200이 와도 rCode가 0이 아니면 실패예요
  if (data.rCode === '0' && Array.isArray(data.data))
    return { ok: true, converted: data.data.map((d) => ({ originalUrl: String(d.originalUrl ?? '') })) };
  const message = String(data.rMessage ?? data.message ?? '');
  if (data.rCode === '400' || /convert/i.test(message)) return { ok: false, convertFailed: true, message };
  throw new CoupangApiError(`쿠팡 API가 알 수 없는 답을 했어요 (${data.rCode ?? data.code ?? r.status} ${message}).`.trim(), 'server');
}

/** 쿠팡 상품 주소를 깔끔하게 (추적용 꼬리표는 빼고 상품·옵션 번호만 남겨요) */
export function productUrlFrom(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const keep = (id: string) => {
    const out = new URL(`https://www.coupang.com/vp/products/${id}`);
    for (const k of ['itemId', 'vendorItemId']) {
      const v = u.searchParams.get(k);
      if (v && /^\d+$/.test(v)) out.searchParams.set(k, v);
    }
    return out.toString();
  };
  const m = u.pathname.match(/^\/vp\/products\/(\d+)/);
  if (m && (host === 'www.coupang.com' || host === 'm.coupang.com' || host === 'coupang.com')) return keep(m[1]);
  // 파트너스 이동 주소(link.coupang.com/re/AFFSDP?pageKey=상품번호…)에도 상품 번호가 들어 있어요
  const pageKey = u.searchParams.get('pageKey');
  if (host === 'link.coupang.com' && u.pathname.startsWith('/re/') && pageKey && /^\d+$/.test(pageKey)) return keep(pageKey);
  return null;
}

const isShortLink = (raw: string) => {
  try {
    const h = new URL(raw).hostname.toLowerCase();
    return h === 'link.coupang.com' || h === 'coupa.ng';
  } catch {
    return false;
  }
};

/**
 * 파트너스 짧은 링크(link.coupang.com/a/…)가 가리키는 상품 주소 알아내기.
 * 이동 안내(redirect)만 따라가고, 쿠팡 상품 페이지 자체는 열지 않아요.
 * useFetch 는 남은 외부 요청 수를 세는 함수예요 (무료 요금제는 한 번에 50번까지).
 */
export async function resolveProductUrl(link: string, useFetch: () => boolean): Promise<string | null> {
  let current = link;
  for (let hop = 0; hop < 4; hop++) {
    const direct = productUrlFrom(current);
    if (direct) return direct;
    if (!isShortLink(current) || !useFetch()) return null;
    let r: Response;
    try {
      r = await fetch(current, { method: 'GET', redirect: 'manual' });
    } catch {
      return null;
    }
    const next = r.headers.get('Location');
    await r.body?.cancel();
    if (r.status < 300 || r.status >= 400 || !next) return null;
    current = new URL(next, current).toString();
  }
  return productUrlFrom(current);
}
