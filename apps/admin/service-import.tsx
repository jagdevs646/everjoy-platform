import { useState, type FormEvent } from 'react';
import { api, ApiError, download } from '../../packages/web/api';
import { rupees, useFormAction } from '../../packages/web/lib';
import { Button, ErrorNote, Field } from '../../packages/web/ui';

type RowError = { row:number; message:string };
type Preview = {
  total:number;
  errors:RowError[];
  preview:{ row:number; workspace:string; name:string; rate:number; unit:'KG'|'PIECE' }[];
};
const url = '/admin/master/services';

export function ServiceImport({ close, onDone }: { close:()=>void; onDone:()=>void }) {
  const [file,setFile] = useState<File>();
  const [preview,setPreview] = useState<Preview>();
  const [saveErrors,setSaveErrors] = useState<RowError[]>([]);
  const {busy,error,submit} = useFormAction();
  const send = (mode:'preview'|'save') => {
    const form = new FormData();
    form.append('file',file!);
    return api<Preview>(url+'/import/'+mode,{form});
  };
  async function review(event:FormEvent) {
    event.preventDefault();
    if (!file || busy) return;
    setPreview(undefined);
    setSaveErrors([]);
    const result = await submit(()=>send('preview'));
    if (result) setPreview(result);
  }
  async function save() {
    if (!file || !preview?.total || preview.errors.length || busy) return;
    setSaveErrors([]);
    const result = await submit(async () => {
      try { return await send('save'); }
      catch (failure) {
        if (failure instanceof ApiError && Array.isArray(failure.details?.errors)) setSaveErrors(failure.details.errors);
        throw failure;
      }
    }, `${preview.total} services imported`);
    if (result) onDone();
  }
  const errors = saveErrors.length ? saveErrors : preview?.errors ?? [];
  return <div className="stack master-editor">
    <section className="ad-card stack">
      <h2>Download the template</h2>
      <p className="muted">Excel drop-downs include workspace codes, units and Yes or No fields. You can also upload CSV with the same headers.</p>
      <div><Button icon="download" busy={busy} onClick={()=>void submit(()=>download(url+'/template','everjoy-services-template.xlsx'))}>Download Excel template</Button></div>
    </section>
    <form className="ad-card stack" onSubmit={review}>
      <h2>Review the import</h2>
      <Field label="Excel or CSV file" hint="Up to 500 services per file. Add a row for each workspace that offers a service.">
        <input type="file" accept=".xlsx,.csv" required disabled={busy} onChange={event=>{
          setFile(event.currentTarget.files?.[0]);
          setPreview(undefined);
          setSaveErrors([]);
        }}/>
      </Field>
      <div><Button type="submit" busy={busy} disabled={!file}>Check file</Button></div>
    </form>
    {error && <ErrorNote error={error}/>}
    {preview && <section className="ad-card stack" aria-live="polite">
      <h2>{errors.length ? 'Fix spreadsheet rows' : `${preview.total} services ready to add`}</h2>
      {errors.length ? <ul style={{maxHeight:'18rem',overflowY:'auto'}}>
        {errors.map(({row,message},index)=><li key={row+'-'+index}>Row {row} · {message}</li>)}
      </ul> : <>
        <ul>{preview.preview.map(row=><li key={row.row}>{row.name} · {row.workspace} · {rupees(row.rate)} per {row.unit==='KG'?'kg':'piece'}</li>)}</ul>
        {preview.total>preview.preview.length && <p className="muted">Showing the first {preview.preview.length} services.</p>}
      </>}
    </section>}
    <div className="master-save">
      <Button type="button" disabled={busy} onClick={close}>Cancel</Button>
      <Button type="button" tone="primary" busy={busy} disabled={!preview?.total || !!errors.length} onClick={()=>void save()}>Import services</Button>
    </div>
  </div>;
}
