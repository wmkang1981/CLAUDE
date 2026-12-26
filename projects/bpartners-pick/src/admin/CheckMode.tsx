import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CroppedImage } from '../shared/CroppedImage';
import { STORE_LABEL, imageSrc, type Product } from '../shared/types';
import { adminApi } from './api';

type Props = {
  products: Product[];
  onUpdated: (p: Product) => void;
  onExit: () => void;
  onError: (e: unknown) => void;
};

/** 결과 버튼 (키보드 숫자로도 누를 수 있어요) */
const RESULTS = [
  { status: 'ok', key: '1', icon: '✅', label: '판매중', cls: 'ok' },
  { status: 'soldout', key: '2', icon: '⚠️', label: '품절', cls: 'warn' },
  { status: 'dead', key: '3', icon: '❌', label: '링크 오류·판매 종료', cls: 'bad' },
  { status: 'unknown', key: '4', icon: '❔', label: '모르겠음', cls: 'none' },
] as const;

const STATUS_TEXT: Record<string, string> = {
  ok: '✅ 판매중',
  soldout: '⚠️ 품절',
  dead: '❌ 링크 오류',
  unknown: '❔ 확인 못함',
  '': '· 점검 전',
};

/** 같은 탭에서 상품 페이지를 차례로 열어요 (탭이 계속 늘어나지 않게) */
const SHOP_TAB = 'bpick-check';

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

export function CheckMode({ products, onUpdated, onExit, onError }: Props) {
  const [skipToday, setSkipToday] = useState(true);
  const [syncSoldout, setSyncSoldout] = useState(true);
  const [onlyDead, setOnlyDead] = useState(false);
  // 점검을 시작할 때의 순서를 고정해요 (중간에 결과가 바뀌어도 순서가 흔들리지 않게)
  const [queue, setQueue] = useState<string[] | null>(null);
  const [index, setIndex] = useState(0);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Record<string, string>>({});
  const noteRef = useRef<HTMLInputElement>(null);

  const deadCount = products.filter((p) => p.link && p.auto_status === 'dead').length;
  const withLink = useMemo(
    () => products.filter((p) => p.link && (!onlyDead || p.auto_status === 'dead')),
    [products, onlyDead],
  );
  const today = startOfToday();
  const candidates = skipToday ? withLink.filter((p) => (p.link_checked_at ?? 0) < today) : withLink;
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const current = queue ? byId.get(queue[index]) : undefined;
  const finished = !!queue && index >= queue.length;

  const openShop = useCallback((p: Product | undefined) => {
    if (p?.link) window.open(p.link, SHOP_TAB);
  }, []);

  const start = () => {
    if (!candidates.length) return;
    setQueue(candidates.map((p) => p.id));
    setIndex(0);
    setDone({});
    setNote('');
    openShop(candidates[0]);
  };

  const advance = useCallback(() => {
    if (!queue) return;
    const next = index + 1;
    setIndex(next);
    setNote('');
    // 버튼을 누른 순간이라 브라우저가 새 탭 열기를 막지 않아요
    openShop(byId.get(queue[next]));
  }, [queue, index, byId, openShop]);

  const record = useCallback(
    async (status: string) => {
      if (!current || busy) return;
      setBusy(true);
      try {
        const { product } = await adminApi.linkCheck(current.id, status, note, syncSoldout);
        onUpdated(product);
        setDone((d) => ({ ...d, [current.id]: status }));
        advance();
      } catch (e) {
        onError(e);
      } finally {
        setBusy(false);
      }
    },
    [current, busy, note, syncSoldout, onUpdated, advance, onError],
  );

  // 키보드: 1~4 결과, → 건너뛰기, O 쇼핑몰 다시 열기 (메모 칸에 글 쓰는 중에는 안 먹어요)
  useEffect(() => {
    if (!queue || finished) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.activeElement === noteRef.current || e.ctrlKey || e.metaKey || e.altKey) return;
      const r = RESULTS.find((x) => x.key === e.key);
      if (r) {
        e.preventDefault();
        void record(r.status);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        advance();
      } else if (e.key.toLowerCase() === 'o') {
        e.preventDefault();
        openShop(current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [queue, finished, record, advance, openShop, current]);

  // 시작 전 화면
  if (!queue) {
    return (
      <div className="ck">
        <div className="ck-head">
          <button type="button" className="btn ghost" onClick={onExit}>
            ← 목록으로
          </button>
          <h2>🔍 링크 점검 모드</h2>
        </div>
        <ol className="ck-how">
          <li>
            <b>점검 시작</b>을 누르면 첫 상품의 쇼핑몰 페이지가 <b>새 탭</b>으로 열려요.
          </li>
          <li>그 탭에서 상품이 잘 보이는지, 품절은 아닌지 확인해요.</li>
          <li>
            이 화면으로 돌아와 결과 버튼을 눌러요 (키보드 <kbd>1</kbd>~<kbd>4</kbd>도 돼요).
          </li>
          <li>
            누르면 저장되고, <b>다음 상품이 같은 탭에서</b> 열려요.
          </li>
        </ol>
        <label className="row checks">
          <input type="checkbox" checked={skipToday} onChange={(e) => setSkipToday(e.target.checked)} />
          오늘 이미 확인한 상품은 건너뛰기
        </label>
        <label className="row checks">
          <input type="checkbox" checked={onlyDead} onChange={(e) => setOnlyDead(e.target.checked)} />
          🤖 자동 점검에서 "링크 끊김"으로 나온 상품만 보기 ({deadCount}개)
        </label>
        <label className="row checks">
          <input type="checkbox" checked={syncSoldout} onChange={(e) => setSyncSoldout(e.target.checked)} />
          점검 결과를 손님 화면의 "품절" 표시에도 반영하기 (⚠️ 품절 → 품절 표시 켜기, ✅ 판매중 → 끄기)
        </label>
        <p className="field-help">
          점검할 상품: <b>{candidates.length}개</b>
          {skipToday && withLink.length !== candidates.length && ` (오늘 확인한 ${withLink.length - candidates.length}개 제외)`}
        </p>
        <p className="field-help warn">
          ⚠️ 새 탭이 안 열리면 브라우저 주소창 오른쪽의 <b>팝업 차단</b> 아이콘을 눌러 이 사이트를 <b>항상 허용</b>으로 바꿔주세요.
        </p>
        <div className="ed-actions">
          <button type="button" className="btn primary big" onClick={start} disabled={!candidates.length}>
            {candidates.length ? '▶ 점검 시작' : '점검할 상품이 없어요'}
          </button>
        </div>
      </div>
    );
  }

  // 다 끝났을 때
  if (finished) {
    const counts = (s: string) => Object.values(done).filter((x) => x === s).length;
    return (
      <div className="ck">
        <h2>🎉 점검을 마쳤어요</h2>
        <div className="ck-result">
          {RESULTS.map((r) => (
            <span key={r.status} className={`lk ${r.cls}`}>
              {r.icon} {r.label} {counts(r.status)}
            </span>
          ))}
          <span className="lk none">⏭ 건너뜀 {queue.length - Object.keys(done).length}</span>
        </div>
        {counts('soldout') + counts('dead') > 0 && (
          <p className="field-help warn">
            ⚠️ 품절이나 링크 오류인 상품은 목록에서 확인하고, 숨기거나 링크를 바꿔주세요.
          </p>
        )}
        <div className="ed-actions">
          <button type="button" className="btn primary big" onClick={onExit}>
            목록으로 돌아가기
          </button>
        </div>
      </div>
    );
  }

  // 점검 중
  const src = current ? imageSrc(current) : null;
  return (
    <div className="ck">
      <div className="ck-head">
        <button type="button" className="btn ghost" onClick={onExit}>
          ■ 점검 끝내기
        </button>
        <h2>
          🔍 점검 중 {index + 1} / {queue.length}
        </h2>
      </div>
      <div className="ck-bar">
        <div style={{ width: `${(index / queue.length) * 100}%` }} />
      </div>

      {current ? (
        <div className="ck-card">
          <span className="ck-thumb">{src && <CroppedImage src={src} crop={current.crop} alt="" />}</span>
          <div className="ck-info">
            <div className="ck-title">
              {current.num !== null && <b className="pl-num">{current.num}</b>}
              {current.title || '(이름 없음)'}
            </div>
            <div className="pl-meta">
              <span className={`pl-store store-${current.store}`}>{STORE_LABEL[current.store]}</span>
              <span>지난 결과: {STATUS_TEXT[current.link_status ?? ''] ?? '· 점검 전'}</span>
              {current.link_checked_at ? <span>{new Date(current.link_checked_at).toLocaleDateString('ko-KR')}</span> : null}
            </div>
            {current.link_note && <p className="field-help">💬 지난 메모: {current.link_note}</p>}
            <button type="button" className="btn small" onClick={() => openShop(current)}>
              🛒 쇼핑몰 페이지 다시 열기 (<kbd>O</kbd>)
            </button>
          </div>
        </div>
      ) : (
        <p className="field-help warn">이 상품은 그새 지워졌어요. 건너뛰기를 눌러주세요.</p>
      )}

      <label className="field">
        <span className="field-label">메모 (선택)</span>
        <input
          ref={noteRef}
          value={note}
          maxLength={300}
          placeholder="예: 옵션 1개만 품절, 가격이 많이 올랐음"
          onChange={(e) => setNote(e.target.value)}
        />
      </label>

      <div className="ck-buttons">
        {RESULTS.map((r) => (
          <button
            key={r.status}
            type="button"
            className={`btn big ck-btn ${r.cls}`}
            disabled={busy || !current}
            onClick={() => void record(r.status)}
          >
            {r.icon} {r.label}
            <kbd>{r.key}</kbd>
          </button>
        ))}
        <button type="button" className="btn big ck-btn" disabled={busy} onClick={advance}>
          ⏭ 건너뛰기 <kbd>→</kbd>
        </button>
      </div>
    </div>
  );
}
