import { useState } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { CroppedImage } from '../shared/CroppedImage';
import { STORE_LABEL, imageSrc, noteTextColor, type Category, type Product } from '../shared/types';

type Props = {
  products: Product[];
  categories: Category[];
  onEdit: (p: Product) => void;
  onNew: (image?: File) => void;
  onReorder: (next: Product[]) => void;
  onToggleHidden: (p: Product) => void;
  onStartCheck: () => void;
};

const LINK_STATUS: Record<string, { icon: string; label: string; cls: string }> = {
  ok: { icon: '✅', label: '판매중', cls: 'ok' },
  soldout: { icon: '⚠️', label: '품절', cls: 'warn' },
  dead: { icon: '❌', label: '링크 오류', cls: 'bad' },
  unknown: { icon: '❔', label: '확인 못함', cls: 'none' },
};

const shortDate = (ms: number) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

/** 링크 점검 결과 표시 (마우스를 올리면 메모가 보여요) */
function LinkBadge({ p }: { p: Product }) {
  const s = p.link ? LINK_STATUS[p.link_status ?? ''] : undefined;
  if (!s) return <span className="lk none" title="아직 점검하지 않았어요">· 링크 점검 전</span>;
  return (
    <span className={`lk ${s.cls}`} title={p.link_note || undefined}>
      {s.icon} {s.label}
      {p.link_checked_at ? ` · ${shortDate(p.link_checked_at)} 확인` : ''}
      {p.link_note ? ' 💬' : ''}
    </span>
  );
}

function Row({ p, cat, onEdit, onToggleHidden }: { p: Product; cat?: Category; onEdit: () => void; onToggleHidden: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: p.id });
  const src = imageSrc(p);
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`pl-row${isDragging ? ' dragging' : ''}${p.hidden ? ' hidden' : ''}`}
    >
      <button type="button" className="pl-handle" title="잡고 위아래로 끌어서 순서 바꾸기" {...attributes} {...listeners}>
        ☰
      </button>
      <button type="button" className="pl-main" onClick={onEdit} title="눌러서 수정하기">
        <span className="pl-thumb">{src ? <CroppedImage src={src} crop={p.crop} alt="" /> : null}</span>
        <span className="pl-info">
          <span className="pl-title">
            {p.num !== null && <b className="pl-num">{p.num}</b>}
            {p.title || '(이름 없음)'}
          </span>
          <span className="pl-meta">
            <span className={`pl-store store-${p.store}`}>{STORE_LABEL[p.store]}</span>
            {cat && (
              <span className="pl-cat" style={{ background: cat.color, color: noteTextColor(cat.color) }}>
                {cat.name}
              </span>
            )}
            {p.soldout && <span className="pl-flag">품절</span>}
            {!p.link && <span className="pl-flag">링크 없음</span>}
            <span>👆 클릭 {p.clicks ?? 0}</span>
            <LinkBadge p={p} />
          </span>
        </span>
      </button>
      <button type="button" className={`pl-eye${p.hidden ? ' off' : ''}`} onClick={onToggleHidden} title={p.hidden ? '숨김 → 보이게 하기' : '보임 → 숨기기'}>
        {p.hidden ? '숨김' : '보임'}
      </button>
    </li>
  );
}

/** 목록 위: 링크 점검 요약 */
function LinkSummary({ products, onStartCheck }: { products: Product[]; onStartCheck: () => void }) {
  const count = (s: string) => products.filter((p) => (p.link_status ?? '') === s).length;
  const last = Math.max(0, ...products.map((p) => p.link_checked_at ?? 0));
  const problems = count('soldout') + count('dead');
  return (
    <div className={`lk-sum${problems ? ' has-problem' : ''}`}>
      <b>🔗 링크 점검</b>
      {last ? <span>마지막 확인 {new Date(last).toLocaleDateString('ko-KR')}</span> : <span>아직 점검 기록이 없어요</span>}
      <span className="lk ok">✅ 판매중 {count('ok')}</span>
      <span className="lk warn">⚠️ 품절 {count('soldout')}</span>
      <span className="lk bad">❌ 링크 오류 {count('dead')}</span>
      <span className="lk none">❔ 확인 못함·점검 전 {count('unknown') + count('')}</span>
      <span className="lk-how">
        <button type="button" className="btn small primary" onClick={onStartCheck}>
          🔍 점검 모드 시작
        </button>{' '}
        쇼핑몰 페이지를 하나씩 열어 보고, 결과 버튼만 누르면 돼요.
      </span>
    </div>
  );
}

export function ProductList({ products, categories, onEdit, onNew, onReorder, onToggleHidden, onStartCheck }: Props) {
  const [over, setOver] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = products.findIndex((p) => p.id === active.id);
    const to = products.findIndex((p) => p.id === over.id);
    onReorder(arrayMove(products, from, to));
  };

  return (
    <div className="pl">
      <button
        type="button"
        className={`drop new${over ? ' over' : ''}`}
        onClick={() => onNew()}
        onDragOver={(e) => {
          if ([...e.dataTransfer.types].includes('Files')) {
            e.preventDefault();
            setOver(true);
          }
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
          onNew(file);
        }}
      >
        <strong>＋ 새 상품 추가</strong>
        <span>눌러서 시작하거나, 상품 사진을 여기로 끌어다 놓으세요</span>
      </button>

      <LinkSummary products={products} onStartCheck={onStartCheck} />

      <p className="pl-tip">
        총 {products.length}개 · 왼쪽 <b>☰</b>를 잡고 끌면 순서가 바뀌어요 (위에 있을수록 먼저 보여요)
        <br />
        📌 쇼핑몰 페이지에서 <b>B.Pick 담기</b>를 누른 뒤 여기서 <kbd>Ctrl</kbd>+<kbd>V</kbd> 하면 새 상품이 바로 만들어져요
      </p>

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={products.map((p) => p.id)} strategy={verticalListSortingStrategy}>
          <ul className="pl-list">
            {products.map((p) => (
              <Row key={p.id} p={p} cat={categories.find((c) => c.id === p.category)} onEdit={() => onEdit(p)} onToggleHidden={() => onToggleHidden(p)} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
    </div>
  );
}
