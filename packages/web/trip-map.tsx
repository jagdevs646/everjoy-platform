import {useEffect,useRef,useState} from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {Button} from './ui';

export default function TripMap({lat,lng}:{lat:number;lng:number}){
  const target=useRef<HTMLDivElement>(null);
  const [live,setLive]=useState(false);
  const [message,setMessage]=useState('');
  const [start,setStart]=useState('');
  useEffect(()=>{
    const end=L.latLng(lat,lng);
    const map=L.map(target.current!,{zoomAnimation:false,scrollWheelZoom:false}).setView(end,16);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,referrerPolicy:'strict-origin-when-cross-origin',
      attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'}).addTo(map);
    L.circleMarker(end,{radius:10,color:'#fff',fillColor:'#b72f45',fillOpacity:1}).bindTooltip('Customer',{permanent:true}).addTo(map);
    let origin:L.CircleMarker|undefined;
    let active=true;
    function locate(p:L.LatLng){
      if(!active)return;
      if(!origin){
        origin=L.circleMarker(p,{radius:9,color:'#fff',fillColor:'#235cc9',fillOpacity:1}).addTo(map);
        map.fitBounds(L.latLngBounds(p,end),{maxZoom:17,padding:[35,35],animate:false});
      }else origin.setLatLng(p);
      setStart(p.lat+','+p.lng);
      const metres=p.distanceTo(end);
      setMessage((metres<1000?Math.round(metres)+' m':(metres/1000).toFixed(1)+' km')+' straight-line distance');
    }
    setStart('');
    setMessage(live?'Finding your location…':'Tap the map to set a starting point.');
    let watch:number|undefined;
    if(live){
      const fail=()=>{if(active)setMessage('Location unavailable. Stop tracking to set a starting point manually.');};
      if(navigator.geolocation) watch=navigator.geolocation.watchPosition(({coords})=>locate(L.latLng(coords.latitude,coords.longitude)),fail,
        {enableHighAccuracy:true,timeout:15000,maximumAge:5000});
      else fail();
    }else map.on('click',e=>locate(e.latlng.wrap()));
    return ()=>{active=false;if(watch!==undefined)navigator.geolocation.clearWatch(watch);map.remove();};
  },[lat,lng,live]);
  return <div className="delivery-map">
    <div className="delivery-tiles" ref={target} aria-label="Trip map"/>
    <small role="status">{message}</small>
    <Button onClick={()=>setLive(!live)}>{live?'Stop tracking':'Use live location'}</Button>
    {start && !live && <a href={'https://www.google.com/maps/dir/?api=1&origin='+encodeURIComponent(start)+'&destination='+lat+','+lng+'&travelmode=driving'} target="_blank" rel="noreferrer">Directions from selected start</a>}
  </div>;
}
