import {useEffect,useState} from 'react';
import {photoReasons} from '../../packages/shared/photo-review';
import {api,fileObjectUrl} from '../../packages/web/api';
import {useEmployee} from '../../packages/web/employee';
import {useFormAction} from '../../packages/web/lib';
import {type CounterStudent,StudentFacts} from '../../packages/web/ops';
import {Button,ErrorNote,Field,Loading} from '../../packages/web/ui';

type Props={
  student:CounterStudent;
  onStudent:(student:CounterStudent)=>void;
  change:()=>void;
  details:()=>void;
};

export function FirstDropoff({student:s,onStudent,change,details}:Props){
  const {can}=useEmployee();
  const {busy,error,submit}=useFormAction();
  const [src,setSrc]=useState('');
  const [failed,setFailed]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [retry,setRetry]=useState(0);
  const [reject,setReject]=useState(false);
  const [reason,setReason]=useState('');
  const [note,setNote]=useState('');
  const pending=s.photo_review==='PENDING' && !s.claimable && !s.complete_profile && !!s.photo;
  const path='/ops/students/'+s.id;
  useEffect(()=>{
    if(!pending||!s.photo)return;
    let live=true,url='';
    setLoaded(false);setFailed(false);setSrc('');
    fileObjectUrl(s.photo).then(value=>{
      if(!live){URL.revokeObjectURL(value);return;}
      url=value;setSrc(url);
    }).catch(()=>{if(live)setFailed(true)});
    return ()=>{live=false;if(url)URL.revokeObjectURL(url)};
  },[s.photo,pending,retry]);
  async function refresh(){
    const updated=await submit(()=>api<CounterStudent>(path));
    if(updated){onStudent(updated);setRetry(n=>n+1);}
  }
  async function decide(decision:'APPROVE'|'REJECT'){
    const body={photo:s.photo,decision,...(decision==='REJECT'?{reason,note}: {})};
    const result=await submit(()=>api<CounterStudent>(path+'/photo/review',{body}),
      decision==='APPROVE'?'Photo approved. You can take the order.':'Photo rejected. The student has been notified.');
    if(result)onStudent(result);
  }
  return <section className="first-dropoff stack">
    <div className="row-between">
      <div><small>First drop-off</small><h2>{s.name}</h2></div>
      <Button size="sm" onClick={change} disabled={busy}>Change student</Button>
    </div>
    <div className="review-profile">
      <div className="stack">
        {pending ? <>
          {failed?<ErrorNote error="Unable to load the photo. Refresh before reviewing."/>:
            src?<img alt={'Profile photo of '+s.name} src={src} onLoad={()=>setLoaded(true)} onError={()=>setFailed(true)}/>:<Loading/>}
          <p>Check that the face is clear and matches the student in front of you. Compare the name and details with their university ID.</p>
        </>:s.photo_review==='REJECTED'?<div role="status" className="stack">
          <b>Waiting for a replacement photo</b><p>{s.photo_reason}</p>
          <p>Ask the student to upload a new photo in Profile, then refresh.</p>
        </div>:<p>Ask the student to finish registration and upload a clear face photo before you take the order.</p>}
        <div className="row-between">
          <Button size="sm" onClick={refresh} disabled={busy}>Refresh</Button>
          <Button size="sm" onClick={details} disabled={busy}>Student details</Button>
        </div>
      </div>
      <StudentFacts s={s}/>
    </div>
    {error&&<ErrorNote error={error}/>}
    {pending && (!can('approve')?<p>Ask a staff member with approval access to review this photo.</p>:
      reject?<form className="stack" onSubmit={e=>{e.preventDefault();void decide('REJECT')}}>
        <Field label="Reason for rejection" hint="The student will see this reason.">
          <select required value={reason} onChange={e=>setReason(e.target.value)}>
            <option value="">Choose a reason</option>
            {photoReasons.map(r=><option key={r}>{r}</option>)}
          </select>
        </Field>
        <Field label={reason==='Other'?'Explain the reason':'Instructions for the student (optional)'}>
          <textarea required={reason==='Other'} maxLength={180} value={note} onChange={e=>setNote(e.target.value)}/>
        </Field>
        <div className="review-actions">
          <Button type="button" disabled={busy} onClick={()=>setReject(false)}>Cancel</Button>
          <Button type="submit" tone="danger" busy={busy} disabled={(!loaded&&!failed)||!reason||(reason==='Other'&&!note.trim())}>Reject and notify</Button>
        </div>
      </form>:<div className="review-actions">
        <Button tone="danger" disabled={busy||(!loaded&&!failed)} onClick={()=>setReject(true)}>Reject photo</Button>
        <Button tone="good" busy={busy} disabled={!loaded} icon="check" onClick={()=>decide('APPROVE')}>Photo and details match · Approve</Button>
      </div>)}
  </section>;
}
