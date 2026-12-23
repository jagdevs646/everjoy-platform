import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from './api';
import { useFormAction, useLoad, when } from './lib';
import { Button, ErrorNote, Field, Loading } from './ui';
import './styles/order-chat.css';

type Message = {
  id:number; kind:'STAFF'|'REPLY'|'STATUS_REQUEST'; body:string; invite_reply:number; created_at:string;
};
type Thread = {
  open:boolean; reachable:boolean; requested:boolean; can_reply:boolean; can_ask_status:boolean;
  messages:Message[]; before:number|null; order_no:string;
};
type Props = {
  id:number; staff?:boolean; mobile?:string|null; canSend?:boolean; onChanged?:()=>void;
};

export function OrderChat({id,staff=false,mobile,canSend=true,onChanged}:Props) {
  const path = `${staff ? '/ops' : '/me'}/orders/${id}/chat`;
  const fetchThread = (before?:number) => api<Thread>(path+(before===undefined?'':`?before=${before}`));
  const thread = useLoad(() => fetchThread(), [path], {every:8_000});
  const [older,setOlder] = useState<Message[]>([]);
  const [olderCursor,setOlderCursor] = useState<number|null>();
  const [body,setBody] = useState('');
  const [invite,setInvite] = useState(false);
  const {busy,error,submit} = useFormAction();
  const sending = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const data = thread.data;
  const newest = data?.messages.at(-1)?.id;
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  },[newest]);

  async function send(payload: object) {
    if (sending.current) return;
    sending.current = true;
    const updated = await submit(()=>api<Thread>(path,{body:payload}));
    sending.current = false;
    if (!updated) {
      void thread.reload();
      return;
    }
    // Update the form immediately and supersede any in-flight refresh.
    thread.set(updated);
    void thread.reload();
    setBody('');
    setInvite(false);
    onChanged?.();
  }

  const cursor = olderCursor===undefined ? data?.before : olderCursor;
  async function loadOlder() {
    if (!cursor) return;
    const previous = await submit(()=>fetchThread(cursor));
    if (previous) {
      setOlder(rows=>[...previous.messages,...rows]);
      setOlderCursor(previous.before);
    }
  }

  function submitMessage(event: FormEvent) {
    event.preventDefault();
    const message = body.trim();
    if (!message || busy) return;
    void send(staff ? {body:message,invite_reply:invite} : {kind:'REPLY',body:message});
  }

  if (thread.error) return <ErrorNote error={thread.error} retry={thread.reload}/>;
  if (!data) return <Loading/>;
  const messages = [...new Map([...older,...data.messages].map(message=>[message.id,message])).values()].sort((a,b)=>a.id-b.id);
  const phone = mobile?.replace(/[\s()-]/g,'');
  const writable = staff ? canSend && data.open && data.reachable : data.can_reply;

  return <section className="order-chat stack" aria-label={'Order messages for '+data.order_no}>
    {!staff && <p className="muted">Order {data.order_no}</p>}
    {staff && data.open && phone && /^\+?\d{7,16}$/.test(phone) && <div>
      <a className="btn btn-quiet btn-md" href={'tel:'+phone}>Call customer</a>
    </div>}
    {!messages.length && <p className="muted">{staff
      ? 'Use this conversation for order-specific updates or questions. Order status is shown separately.'
      : 'Messages from the laundry team about this order will appear here.'}</p>}
    {!!messages.length && <div className="order-chat-history" ref={scroll}>
      {cursor && <Button size="sm" disabled={busy} onClick={()=>void loadOlder()}>Older messages</Button>}
      <ol aria-live="polite" aria-label="Conversation">
        {messages.map(message => {
          const own = staff ? message.kind==='STAFF' : message.kind!=='STAFF';
          return <li key={message.id} className={own?'mine':undefined}>
            <header><b>{own?'You':staff?'Customer':'Laundry team'}</b><time dateTime={message.created_at}>{when(message.created_at,'short')}</time></header>
            <p>{message.body}</p>
            {message.kind==='STAFF' && !!message.invite_reply && <small>Reply requested</small>}
          </li>;
        })}
      </ol>
    </div>}
    {!data.open ? <p className="muted">This order is closed. You can still read its messages.</p> : staff && !data.reachable ?
      <p className="muted">This customer needs an active account to receive messages. Use their phone number if available.</p> :
      !staff && !writable && !data.can_ask_status && <p className="muted">{data.requested
        ? 'You’ve already asked for a status update. The laundry team will reply here.'
        : 'You can reply when the laundry team asks a question, or request one status update if your order is late.'}</p>}
    {writable && <form className="stack" onSubmit={submitMessage}>
      {staff && <div className="rush-chips" aria-label="Quick questions">
        {[
          ['Stain check','We noticed a stain. May we try a separate stain treatment?'],
          ['Care instructions','Are there any special washing instructions for this load?'],
          ['Item count','Could you confirm the number of items you dropped off?'],
        ].map(([label,text])=><button key={label} type="button" disabled={busy || body.length+text.length+1>1000} onClick={()=>{setBody(prev=>prev?prev+' '+text:text);setInvite(true);}}>{label}</button>)}
      </div>}
      <Field label={staff?'Message':'Your reply'}><textarea required maxLength={1000} rows={3}
        placeholder={staff?'Write an update or question about this order':'Reply to the laundry team'}
        value={body} disabled={busy} onChange={event=>setBody(event.target.value)}/></Field>
      {staff && <label className="order-chat-invite">
        <input type="checkbox" checked={invite} disabled={busy} onChange={event=>setInvite(event.target.checked)}/>
        Ask the customer to reply
      </label>}
      <div><Button tone="primary" type="submit" busy={busy} disabled={!body.trim()}>{staff?'Send message':'Send reply'}</Button></div>
    </form>}
    {!staff && data.can_ask_status && <div>
      <Button disabled={busy} onClick={()=>void send({kind:'STATUS_REQUEST'})}>Ask for a status update</Button>
      <small className="muted"> You can request an update once for this late order.</small>
    </div>}
    {error && <ErrorNote error={error}/>}
  </section>;
}
