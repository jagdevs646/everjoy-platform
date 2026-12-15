import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Button } from './ui';
import { translate as t } from './i18n';

export type Pin={lat:number;lng:number};
export default function DeliveryMap({pin,change,label="Pickup location"}:{label?:string;pin:Pin|null;change:(pin:Pin|null)=>void}) {
  const container=useRef<HTMLDivElement>(null);
  const map=useRef<L.Map|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [tilesFailed,setTilesFailed]=useState(false);
  const initial=useRef(pin);
  useEffect(()=>{
    // The sheet may close immediately after a tap. Avoid a delayed zoom callback on a removed map.
    const view=L.map(container.current!,{zoomAnimation:false,scrollWheelZoom:false,minZoom:3,maxZoom:19})
      .setView(initial.current??[22.5,79],initial.current?17:4);
    map.current=view;
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
      attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      referrerPolicy:'strict-origin-when-cross-origin',maxZoom:19,
    }).on('tileerror',()=>setTilesFailed(true)).on('tileload',()=>setTilesFailed(false)).addTo(view);
    view.on('click',(e:L.LeafletMouseEvent)=>{
      const point=e.latlng.wrap();
      view.setView(point,Math.min(18,view.getZoom()+3));
      change(point);
    });
    const observer=new ResizeObserver(()=>view.invalidateSize());
    observer.observe(container.current!);
    return ()=>{observer.disconnect();view.remove();map.current=null;};
  },[change]);
  useEffect(()=>{
    if(!pin || !map.current) return;
    const marker=L.marker(pin,{draggable:true,title:t(label),icon:L.divIcon({
      className:'ej-map-pin',html:'<span></span>',iconSize:[30,30],iconAnchor:[15,30],
    })}).addTo(map.current);
    marker.on('dragend',()=>change(marker.getLatLng().wrap()));
    return ()=>{marker.remove();};
  },[pin,change]);
  function locate(){
    const fail=()=>{setBusy(false);setError(t('Location unavailable. Tap the map or enter the address.'));};
    if(!navigator.geolocation) return fail();
    setBusy(true);setError('');
    navigator.geolocation.getCurrentPosition(({coords})=>{
      if(!map.current) return;
      const p={lat:coords.latitude,lng:coords.longitude};
      map.current.setView(p,17);change(p);setBusy(false);
    },fail,{enableHighAccuracy:true,timeout:12000,maximumAge:30000});
  }
  return <div className="delivery-map">
    <div className="row-between">
      <Button size="sm" type="button" onClick={locate} busy={busy}>{t('Use my location')}</Button>
      {pin && <Button type="button" size="sm" tone="plain" onClick={()=>change(null)}>{t('Remove pin')}</Button>}
    </div>
    <div ref={container} className="delivery-tiles" aria-label={t(label)}/>
    <small role="status">{error || (tilesFailed ? t('Map unavailable. You can still save a typed address.') :
      pin ? t('Pin added. Drag it to your entrance.') : t('Tap to place a pin, or just enter your address.'))}</small>
  </div>;
}
