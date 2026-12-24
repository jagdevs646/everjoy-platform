import {useId} from 'react';
import './styles/spin.css';

type Scene='welcome'|'retail'|'campus'|'admin'|'staff'|'hero';
const ink='#142344', paper='#fffdf3', lemon='#ffce42', red='#ff6949';
const palettes:Record<Scene,[string,string]>={
  welcome:['#3262ef','#b7d6ff'],hero:['#2453ed','#bfd9ff'],campus:['#2265d9','#a1ddf3'],
  retail:['#6847c5','#daccff'],admin:['#0070f2','#cfe7ff'],staff:['#de6922','#ffdc8b']
};

function Sneaker({color}:{color:string}){
  return <g>
    <path fill={color} d="M-34 2Q-34-10-25-11H13L25 0C50-9 72-1 76 21Q78 37 58 39H-32Z"/>
    <path fill={paper} d="M43 1Q64-7 75 14L76 25H30Q30 12 43 1ZM-35 22H79V34Q78 42 64 42H-35Z"/>
    <path fill="none" d="M9-4L1 6M22 0L14 10M-31 31H76" strokeWidth="3"/>
    <circle cx="-17" cy="6" r="4" fill={paper} strokeWidth="3"/>
  </g>
}
function Prop({kind}:{kind:Scene}){
  if(kind==='campus') return <g transform="rotate(10)" fill={paper}>
    <rect x="-57" y="-60" width="114" height="135" rx="14"/><path fill={lemon} d="M-55-34V-48Q-55-60-43-60H43Q55-60 55-48V-34Z"/>
    <path d="M-12-46H12M-30 58H30"/>
    <path strokeWidth="11" fill="none" d="M-31-14H-12V5H-31ZM9-14H28V5H9ZM-31 20H-12V39H-31ZM10 21H27V37M9 38H10"/>
  </g>;
  if(kind==='retail') return <g fill={paper} transform="rotate(9)">
    <path fill={lemon} d="M-56-19H56L72 66H-72Z"/><path fill="none" d="M-29-18V-33A29 29 0 0 1 29-33V-18"/>
    <path d="M-32 21L0-5L32 21H23V48H-23V21Z"/><path d="M-5 48V30H5V48"/>
  </g>;
  if(kind==='admin') return <g transform="rotate(11)" fill={paper}>
    <rect x="-64" y="-67" width="128" height="149" rx="10"/><rect x="-28" y="-76" width="56" height="20" rx="6" fill={lemon}/>
    <path d="M-40 27V9H-23V27ZM-9 27V-10H8V27ZM22 27V-32H39V27Z" fill={palettes.admin[0]}/>
    <path d="M-40 46H40M-40 62H10" strokeWidth="4"/>
  </g>;
  if(kind==='staff') return <g transform="rotate(10)" fill={paper}>
    <path d="M0-55V-64Q25-80 7-91Q-10-98-12-80M-72-19L0-55L72-19Z" fill="none"/>
    <path d="M-25-42L-65-27L-82 14L-45 26V78H45V26L82 14L65-27L25-42Q0-13-25-42Z" fill={lemon}/>
    <path d="M-45 26V3M45 26V3M8 6H31V26Q20 38 8 26Z"/>
  </g>;
  return <g transform="rotate(10)" fill={paper}>
    <path d="M-29 41Q-67 3-50-15Q-43-24-22-3L-50-61C-60-86-33-91-23-72L-2-27L10-78C16-100 46-93 41-68L29-21Q45-26 48-8Q69-2 57 22Q47 44 25 50Z"/>
    <path fill="none" d="M29-21Q6-12 14 5Q23 14 36 1M48-8Q30 4 39 15Q47 24 57 14M-22-3Q9-8 2 11L-14 15Q-1 20 0 31"/>
    <rect x="-34" y="38" width="66" height="20" rx="10"/>
  </g>;
}

// All six scenes share one hand-drawn machine. The drum, sock, eyes and
// accessories are independent so they can respond to motion preferences.
export function Spin({kind}:{kind:Scene}){
  const cut=useId();
  const [blue,sky]=palettes[kind];
  const trim=kind==='admin'?'#55b4ff':red;
  const waving=kind==='welcome'||kind==='hero';
  return <svg className="spin-art" aria-hidden="true" viewBox="0 0 620 500" fill="none" stroke={ink} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
    <defs><clipPath id={cut}><circle cx="285" cy="256" r="93"/></clipPath></defs>
    <ellipse cx="315" cy="455" rx="222" ry="16" fill={ink} stroke="none" opacity=".16"/>
    <circle cx="316" cy="240" r="209" fill={sky} stroke="none"/>
    <g className="spin-stars" fill={lemon}>
      <path d="M100 94Q102 149 144 151Q102 154 100 208Q96 154 57 151Q97 148 100 94Z"/>
      <path d="M533 300Q535 343 568 346Q535 350 533 392Q529 350 496 346Q529 343 533 300Z"/>
      <path d="M464 21Q466 51 490 53Q466 55 464 87Q461 55 437 53Q461 50 464 21Z"/>
    </g>
    <g fill={paper} strokeWidth="4">
      <circle cx="160" cy="60" r="13"/><circle cx="559" cy="277" r="10"/><circle cx="93" cy="382" r="8"/>
    </g>
    <g strokeWidth="24"><path d="M248 362Q260 409 214 420M335 349Q345 410 391 417"/></g>
    <g transform="translate(202 415) scale(-1 1)"><Sneaker color={trim}/></g>
    <g transform="translate(400 416) rotate(-6)"><Sneaker color={trim}/></g>
    <path d="M173 239C91 227 80 279 118 311M393 246Q500 290 508 192" strokeWidth="19"/>
    <g transform="rotate(-7 300 248)">
      <rect x="167" y="75" width="269" height="303" rx="31" fill={blue}/>
      <rect x="146" y="75" width="269" height="303" rx="31" fill={paper}/>
      <path d="M146 144H434M162 357H398" strokeWidth="4"/>
      <rect x="167" y="98" width="87" height="25" rx="6" fill={sky}/>
      <path d="M179 109H227" strokeWidth="4"/>
      <circle cx="307" cy="110" r="7" fill={trim}/><circle cx="331" cy="110" r="7" fill={lemon}/>
      <circle cx="378" cy="110" r="20" fill={blue}/><path d="M378 108L386 99" stroke={paper}/>
      <circle cx="285" cy="256" r="111" fill={blue}/>
      <circle cx="285" cy="256" r="93" fill={sky}/>
      <g clipPath={'url(#'+cut+')'}>
        <g className="spin-drum" fill={paper} strokeWidth="4">
          <path d="M148 284Q187 237 236 274T331 268T420 284V397H148Z"/>
          <path d="M136 311Q194 275 243 302T334 292T433 320V398H136Z" fill={lemon}/>
          <circle cx="207" cy="242" r="12"/><circle cx="218" cy="211" r="6"/><circle cx="339" cy="276" r="11"/>
        </g>
        <g fill={ink} className="spin-eyes">
          <ellipse cx="255" cy="232" rx="8" ry="18"/><ellipse cx="310" cy="232" rx="8" ry="18"/>
        </g>
        <path d="M257 264Q282 296 310 264M249 267L258 258M307 258L317 267" strokeWidth="6"/>
        <path d="M224 260H236M330 260H342" stroke={red} strokeWidth="10"/>
      </g>
      <path d="M186 244A100 100 0 0 1 254 160" stroke={paper} strokeWidth="4"/>
      <rect x="379" y="228" width="19" height="55" rx="9" fill={paper}/>
      <path fill={lemon} d="M207 75Q208 57 235 58H337Q362 58 356 75Z"/>
      <path fill={trim} d="M225 58Q211 39 242 37H342Q361 38 352 58Z"/>
      <path d="M244 48H317M231 68H289" strokeWidth="3"/>
    </g>
    <g className="spin-hand"><g transform={waving?'translate(518 147)':'translate(508 155)'}><Prop kind={kind}/></g></g>
    <g transform="translate(130 319) rotate(-24)" fill={paper}>
      <rect x="-25" y="-27" width="57" height="20" rx="10"/>
      <path d="M-20-7Q-36 12-17 32Q-8 44 5 36Q26 42 35 20Q55 19 47 0Q41-12 27-7Z"/>
      <path d="M-2 15Q-6 31 5 36M15 14Q13 26 24 31"/>
    </g>
    <g strokeWidth="5"><path d="M46 245L64 251M43 274L61 270M554 82L565 62M570 98L594 88"/></g>
  </svg>
}
