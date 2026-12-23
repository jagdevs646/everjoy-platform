import { api } from '../../packages/web/api';
import { useLoad } from '../../packages/web/lib';
import { Button, Empty, ErrorNote, Icon, Loading } from '../../packages/web/ui';

export const dashboardLanes = [
  { key:'LATE', count:'late', label:'Late' },
  { key:'READY', count:'ready', label:'Ready' },
  { key:'WASHING', count:'washing', label:'Washing' },
  { key:'RECEIVED', count:'received', label:'Received' },
  { key:'MESSAGES', count:'messages', label:'Needs reply' },
] as const;
export type DashboardLane = typeof dashboardLanes[number]['key'];
type Counts = Record<typeof dashboardLanes[number]['count'],number>;
type DashboardRow = {
  id:number; name:string; code:string; kind:'CAMPUS'|'RETAIL'; counts:Counts;
  offices:{id:number;name:string;location:string;counts:Counts}[];
};
export const activeCount = (c:Counts) => c.received+c.washing+c.ready;
export function useDashboard(enabled:boolean,revision:number) {
  return useLoad(async()=>enabled ? (await api<{rows:DashboardRow[]}>('/ops/order-dashboard',{workspace:''})).rows : [],
    [enabled,revision],{every:15_000});
}

export function OrderDashboard({dashboard,onQueue,canChat,newOrder,bookings,currentId}:{
  dashboard:ReturnType<typeof useDashboard>; currentId:number;
  onQueue:(workspace:number,lane:DashboardLane,office?:number)=>void; canChat:boolean; newOrder?:()=>void; bookings?:()=>void;
}) {
  const places=dashboard.data ?? [];
  const active=places.reduce((n,w)=>n+activeCount(w.counts),0);
  const current=places.find(w=>w.id===currentId);
  const metrics = (counts:Counts,workspace:number,office?:number) =>
    <div className="sf-dashboard-metrics">
      {dashboardLanes.slice(0,4).map(lane=><button className={'lane-'+lane.count}
        key={lane.key} onClick={()=>onQueue(workspace,lane.key,office)}>
        <b>{counts[lane.count]}</b><span>{lane.label}</span>
      </button>)}
      {canChat && counts.messages>0 && office!==undefined && <button className="office-replies"
        onClick={()=>onQueue(workspace,'MESSAGES',office)}>{counts.messages} need a reply</button>}
    </div>;
  return <section className="sf-page sf-dashboard">
    <header className="row-between">
      <div><h1>Order dashboard</h1>{dashboard.data && <small>{active} active · {places.length} {places.length===1?'workspace':'workspaces'}</small>}</div>
      {newOrder && <Button icon="plus" tone="primary" onClick={newOrder}>New order</Button>}
    </header>
    {dashboard.error && <ErrorNote error={dashboard.error} retry={dashboard.reload}/>}
    {!dashboard.data ? !dashboard.error && <Loading/> : !places.length ?
      <Empty icon="building" title="No workspaces assigned"/> : <>
      {places.map(({id,name,counts:c})=> (c.late>0 || canChat && c.messages>0) &&
        <div key={id} className="rush-alert">
          <Icon name="alert" size={22}/>
          <div><div>{c.late>0 && <button onClick={()=>onQueue(id,'LATE')}>{c.late} late <Icon name="next" size={15}/></button>}
            {canChat && c.messages>0 && <button onClick={()=>onQueue(id,'MESSAGES')}>{c.messages} need a reply <Icon name="next" size={15}/></button>}</div>
            <small>{name}</small></div>
        </div>)}
      <div className="rush-actions">
        <Button icon="basket" onClick={()=>onQueue(currentId,'READY')}>Ready for pickup ({current?.counts.ready ?? 0})</Button>
        {bookings && <Button icon="truck" onClick={bookings}>Dispatch trips</Button>}
      </div>
      <header className="row-between"><h2>All counters</h2><small>Tap a count to filter</small></header>
      <div className="sf-dashboard-list">
        {places.map(place=><article key={place.id} className="sf-dashboard-group">
          <section className="sf-dashboard-card">
            <header><div><h2>{place.name}</h2><small>{place.kind==='CAMPUS'?'Campus':'Retail outlet'} · {place.code}</small></div>
              <strong>{activeCount(place.counts)} active</strong></header>
            {metrics(place.counts,place.id)}
          </section>
          {place.offices.map(office=><section key={office.id} className="sf-dashboard-card">
            <header><div><h2>{office.name}</h2><small>{office.location || place.name}</small></div>
              <strong>{activeCount(office.counts)} active</strong></header>
            {metrics(office.counts,place.id,office.id)}
          </section>)}
        </article>)}
      </div>
    </>}
  </section>;
}
