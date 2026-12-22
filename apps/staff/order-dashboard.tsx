import { api } from '../../packages/web/api';
import { useLoad } from '../../packages/web/lib';
import { Button, Empty, ErrorNote, Loading } from '../../packages/web/ui';

export const dashboardLanes = [
  { key:'RECEIVED', count:'received', label:'Received' },
  { key:'WASHING', count:'washing', label:'Washing' },
  { key:'READY', count:'ready', label:'Ready' },
  { key:'LATE', count:'late', label:'Late' },
  { key:'MESSAGES', count:'messages', label:'Needs reply' },
] as const;
export type DashboardLane = typeof dashboardLanes[number]['key'];
type Counts = Record<typeof dashboardLanes[number]['count'],number>;
type DashboardRow = {
  id:number; name:string; code:string; kind:'CAMPUS'|'RETAIL'; counts:Counts;
  offices:{id:number;name:string;location:string;counts:Counts}[];
};

export function OrderDashboard({onQueue,canChat,newOrder}:{
  onQueue:(workspace:number,lane:DashboardLane,office?:number)=>void; canChat:boolean; newOrder?:()=>void;
}) {
  const dashboard = useLoad(() => api<{rows:DashboardRow[]}>('/ops/order-dashboard',{workspace:''}),[],{every:15_000});
  const lanes = dashboardLanes.filter(lane=>canChat || lane.key!=='MESSAGES');
  const metrics = (counts:Counts,workspace:number,office?:number) =>
    <div className="sf-dashboard-metrics">
      {lanes.map(lane=><button className={lane.key==='LATE' && counts.late ? 'attention' : undefined}
        key={lane.key} onClick={()=>onQueue(workspace,lane.key,office)}>
        <b>{counts[lane.count]}</b><span>{lane.label}</span>
      </button>)}
    </div>;
  return <section className="sf-page sf-dashboard stack">
    <div className="row-between">
      <div><h1>Order dashboard</h1><p className="muted">Open orders across your assigned workspaces. Select a count to open its queue.</p></div>
      {newOrder && <Button icon="plus" tone="primary" onClick={newOrder}>New order</Button>}
    </div>
    {dashboard.error && <ErrorNote error={dashboard.error} retry={dashboard.reload}/>}
    {!dashboard.data ? !dashboard.error && <Loading/> : !dashboard.data.rows.length ?
      <Empty icon="building" title="No workspaces assigned"/> :
      <div className="sf-dashboard-list">
        {dashboard.data.rows.map(place=><article key={place.id} className="sf-dashboard-card stack">
          <header><h2>{place.name}</h2><small>{place.kind==='CAMPUS'?'Campus':'Retail outlet'} · {place.code}</small></header>
          {metrics(place.counts,place.id)}
          {!!place.offices.length && <details className="sf-dashboard-offices" open={place.offices.length<=3}>
            <summary>Laundry offices</summary>
            {place.offices.map(office=><section key={office.id} className="sf-dashboard-office stack">
              <div><b>{office.name}</b>{office.location && <small> · {office.location}</small>}</div>
              {metrics(office.counts,place.id,office.id)}
            </section>)}
          </details>}
        </article>)}
      </div>}
  </section>;
}
