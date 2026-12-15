import { useState } from 'react';
import QRCode from 'qrcode';
import type { Order } from './api';
import { saveDownload } from './api';
import { translate } from './i18n';
import type { InvoiceItem } from './invoice';
import { useFormAction } from './lib';
import { Button, ErrorNote, Field } from './ui';

const TAGS_PER_SHEET = 24;

async function prepareTags(order: Pick<Order, 'id' | 'order_no'>, item: InvoiceItem, line: number, first: number, last: number) {
  const columns = 3;
  const width = 420;
  const height = 180;
  const count = last - first + 1;
  const canvas = document.createElement('canvas');
  canvas.width = width * Math.min(columns, count);
  canvas.height = height * Math.ceil(count / columns);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(translate("Could not prepare the garment tags."));
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let piece = first; piece <= last; piece++) {
    const index = piece - first;
    const x = (index % columns) * width;
    const y = Math.floor(index / columns) * height;
    const code = `EJG1:${order.id}.${line}.${piece}`;
    const matrix = QRCode.create(code, { errorCorrectionLevel: 'M' }).modules;
    const scale = Math.floor(139 / (matrix.size + 8));
    ctx.strokeStyle = '#777';
    ctx.strokeRect(x + .5, y + .5, width - 1, height - 1);
    ctx.fillStyle = '#111';
    for (let row = 0; row < matrix.size; row++) {
      for (let col = 0; col < matrix.size; col++) {
        if (matrix.get(row, col)) ctx.fillRect(x + 10 + (col + 4) * scale, y + 19 + (row + 4) * scale, scale, scale);
      }
    }
    const textX = x + 162;
    ctx.font = 'bold 24px sans-serif';
    ctx.fillText(order.order_no, textX, y + 43, 246);
    ctx.font = '19px sans-serif';
    ctx.fillText(item.garment || item.service_name, textX, y + 76, 246);
    ctx.fillText(translate("Piece {number} of {total}", { number: piece, total: item.clothes_count }), textX, y + 107, 246);
    ctx.font = '17px monospace';
    ctx.fillText(code, textX, y + 140, 246);
  }
  const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!image) throw new Error(translate("Could not prepare the garment tags."));
  await saveDownload(image, `everjoy-garment-tags-${order.id}-${line}-${first}-${last}.png`);
}

export function GarmentNotes({ item }: { item: InvoiceItem }) {
  if (!item.condition_note && !item.care_note) return null;
  return <dl className="garment-notes">
    {item.condition_note && <><dt>{translate("Condition at drop-off")}</dt><dd>{item.condition_note}</dd></>}
    {item.care_note && <><dt>{translate("Care instructions")}</dt><dd>{item.care_note}</dd></>}
  </dl>;
}

export function GarmentTags({ order, items }: { order: Pick<Order, 'id' | 'order_no'>; items: InvoiceItem[] }) {
  const [selected, setSelected] = useState(0);
  const [page, setPage] = useState(0);
  const { busy, error, submit } = useFormAction();
  const item = items[selected];
  if (!item?.line_no) return null;
  const line = item.line_no;
  const first = page * TAGS_PER_SHEET + 1;
  const last = Math.min(first + TAGS_PER_SHEET - 1, item.clothes_count);
  const pages = Math.ceil(item.clothes_count / TAGS_PER_SHEET);
  return <details className="garment-tags">
    <summary>{translate("Garment tags")}</summary>
    <form className="stack" onSubmit={e => {
      e.preventDefault();
      void submit(async () => { await prepareTags(order, item, line, first, last); return true; });
    }}>
      <Field label={translate("Service")}>
        <select value={selected} onChange={e => { setSelected(Number(e.target.value)); setPage(0); }}>
          {items.map((value, index) => <option key={value.line_no} value={index}>
            {index + 1}. {value.service_name}{value.garment && ` · ${value.garment}`}
          </option>)}
        </select>
      </Field>
      <GarmentNotes item={item} />
      {pages > 1 && <Field label={translate("Pieces")}><select value={page} onChange={e => setPage(Number(e.target.value))}>
        {Array.from({ length: pages }, (_, index) => {
          const start = index * TAGS_PER_SHEET + 1;
          return <option value={index} key={index}>
            {translate("Pieces {first}–{last}", { first: start, last: Math.min(start + TAGS_PER_SHEET - 1, item.clothes_count) })}
          </option>;
        })}
      </select></Field>}
      {error && <ErrorNote error={error} />}
      <Button icon="download" busy={busy}>{translate("Download printable tags")}</Button>
    </form>
  </details>;
}

export function GarmentMatch({ order, items }: { order: Order; items?: InvoiceItem[] }) {
  const match = order.garment_match;
  const item = items?.find(line => line.line_no === match?.line_no);
  if (!match || !item) return null;
  return <section className="garment-tags">
    <h2>{item.service_name}{item.garment && ` · ${item.garment}`}</h2>
    <p>{translate("Piece {number} of {total}", { number: match.piece_no, total: item.clothes_count })}</p>
    {item.tag_no && <p>{translate("Basket card")} · <b>{item.tag_no}</b></p>}
    <GarmentNotes item={item} />
    <p>{translate("This tag identifies a garment. Use the customer’s slip or verify their ID separately for pickup.")}</p>
  </section>;
}
