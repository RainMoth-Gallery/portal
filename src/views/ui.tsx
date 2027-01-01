/** @jsxImportSource hono/jsx */
import type { Child, FC } from 'hono/jsx';
import { raw } from 'hono/html';
import { getContext } from 'hono/context-storage';
import type { AppEnv } from '../env';
import { permissionsOf } from '../lib/auth';

// ---------- Areas: one person can be a volunteer, an artist and on the committee ----------
export type Area = 'volunteer' | 'artist' | 'committee';
export const AREA_HOME: Record<Area, string> = { volunteer: '/?area=volunteer', artist: '/artist', committee: '/committee' };
const AREA_LABEL: Record<Area, string> = { volunteer: 'Volunteer', artist: 'My artwork', committee: 'Committee' };

/** The areas the signed-in person can use, in menu order. */
export function areasFor(perms: Set<string>): Area[] {
  const out: Area[] = [];
  if (perms.has('roster.self')) out.push('volunteer');
  if (perms.has('artist.self')) out.push('artist');
  if (perms.has('committee.view')) out.push('committee');
  return out;
}

function myAreas(): Area[] {
  try {
    const c = getContext<AppEnv>();
    return areasFor(permissionsOf(c.get('person'), c.get('settings')));
  } catch {
    return [];
  }
}

/** Shown only to people with two or more areas. One tap moves between them. */
export const AreaSwitch: FC<{ current: Area }> = ({ current }) => {
  const areas = myAreas();
  if (areas.length < 2) return null;
  return (
    <nav class="area-switch no-print" aria-label="Switch area">
      {areas.map((a) => <a href={AREA_HOME[a]} aria-current={a === current ? 'page' : undefined}>{AREA_LABEL[a]}</a>)}
    </nav>
  );
};

/**
 * "Are you sure?" for committee buttons. Put data-confirm (the question) on the submit button, with
 * data-confirm-text (what will happen) and data-confirm-yes (the yes button). Nothing is sent until yes.
 * Fields marked data-say are read back in the box: a ticked choice says its data-say, other fields say
 * data-say followed by what is in them ("$" shows the amount as money).
 */
const CONFIRM_SCRIPT = `<script>(function(){document.addEventListener('submit',function(e){var b=e.submitter,f=e.target;if(!b||!b.dataset.confirm||!window.HTMLDialogElement)return;if(f.dataset.sure){delete f.dataset.sure;return}e.preventDefault();var d=document.createElement('dialog');d.className='confirm';d.setAttribute('aria-labelledby','confirm-title');var h=document.createElement('h2');h.id='confirm-title';h.textContent=b.dataset.confirm;d.appendChild(h);var t=[].map.call(f.querySelectorAll('[data-say]'),function(i){var s=i.dataset.say;if(i.type==='radio')return i.checked?s:'';if(i.tagName==='SELECT')return s+i.options[i.selectedIndex].text;var v=i.value.replace(/[$, ]/g,'');if(s==='$')return v&&!isNaN(v)?'$'+Number(v).toFixed(2):i.value;return s+i.value});t.push(b.dataset.confirmText);t.filter(Boolean).forEach(function(x){var p=document.createElement('p');p.textContent=x;d.appendChild(p)});var r=document.createElement('div');r.className='stack';var y=document.createElement('button'),n=document.createElement('button');y.type=n.type='button';y.className='btn btn-big '+(b.classList.contains('btn-danger')?'btn-danger-solid':'btn-primary');y.textContent=b.dataset.confirmYes||'Yes';n.className='btn btn-big';n.textContent='No, go back';y.onclick=function(){y.disabled=true;d.close();f.dataset.sure='1';f.requestSubmit(b)};n.onclick=function(){d.close()};d.onclose=function(){d.remove()};r.appendChild(y);r.appendChild(n);d.appendChild(r);document.body.appendChild(d);d.showModal();n.focus()})})();</script>`;

export const Layout: FC<{ title: string; access?: AccessInfo | null; children?: Child }> = ({ title, access, children }) => (
  <>
    {raw('<!doctype html>')}
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <title>{title} · Rain Moth Gallery</title>
        <link rel="icon" href="/favicon.png" />
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <meta name="apple-mobile-web-app-title" content="Rain Moth" />
        <meta name="theme-color" content="#8f2f22" />
        <link rel="stylesheet" href="/styles.css" />
      </head>
      <body>
        {children}
        {raw(CONFIRM_SCRIPT)}
        {access ? <AccessNote {...access} /> : null}
      </body>
    </html>
  </>
);

export type AccessInfo = { who: string; detail: string };

/** Demo-mode note saying who can see the page. */
export const AccessNote: FC<AccessInfo> = ({ who, detail }) => (
  <div class="access-note no-print" role="status" id="access-note">
    <div class="grow">
      <span class="tag">Demo · who can see this</span>
      <b>{who}</b>
      <small>{detail}</small>
    </div>
    <button type="button" aria-label="Hide this note" onclick="this.parentElement.remove()">✕</button>
  </div>
);

export const Flash: FC<{ msg?: string | null; kind?: 'ok' | 'warn' | 'info' }> = ({ msg, kind = 'ok' }) =>
  msg ? <div class={`notice notice-${kind}`} role="status">{msg}</div> : null;

// ---------- Phone ----------
export const PhoneShell: FC<{ label: string; back?: string; footer?: Child; area?: Area; children?: Child }> = ({ label, back, footer, area, children }) => (
  <div class="phone">
    <header class="phone-header">
      {back ? <a class="back" href={back}><span aria-hidden="true">‹</span> {back === '/' || back === '/artist' ? 'Home' : 'Back'}</a> : <img src="/logo.jpg" alt="Rain Moth Gallery" style="width:44px;height:44px;object-fit:contain" />}
      <span class="eyebrow">{label}</span>
    </header>
    {area ? <AreaSwitch current={area} /> : null}
    <main class="phone-main">{children}</main>
    {footer ? <footer class="phone-footer">{footer}</footer> : null}
  </div>
);

// ---------- Tablet ----------
/**
 * On a PIN-protected page: go back to the desk home when the PIN runs out. Anything half typed is kept
 * in this tab and put back the next time the page is opened (behind the PIN again). Fields marked
 * data-no-keep are never put back.
 */
const pinTimeout = (ms: number) => `<script>(function(){
var end=Date.now()+${Math.max(0, Math.round(ms))},key='rm-pin-draft:'+location.pathname,here=location.pathname+location.search;
function fields(){return [].filter.call(document.querySelectorAll('input[name],select[name],textarea[name]'),function(e){return e.type!=='hidden'&&e.type!=='file'&&!e.hasAttribute('data-no-keep')})}
function tick(e){return e.type==='radio'||e.type==='checkbox'}
function changed(e){if(tick(e))return e.checked!==e.defaultChecked;if(e.tagName==='SELECT'){var o=[].filter.call(e.options,function(x){return x.defaultSelected})[0]||e.options[0];return !!o&&e.value!==o.value}return e.value!==e.defaultValue}
var draft=null;try{draft=JSON.parse(sessionStorage.getItem(key))}catch(x){}
if(draft){
  if(draft.url!==here){location.replace(draft.url);draft.url=location.pathname+location.search}
  else{fields().forEach(function(e){if(!(e.name in draft.values)||e.disabled)return;var v=draft.values[e.name];if(tick(e))e.checked=e.value===v;else e.value=v});try{sessionStorage.removeItem(key)}catch(x){}}
}
function check(){if(Date.now()<end)return false;var f=fields();if(f.some(changed)||(location.search&&document.querySelector('form input,form select,form textarea'))){var values={};f.forEach(function(e){if(!tick(e)||e.checked)values[e.name]=e.value});try{sessionStorage.setItem(key,JSON.stringify({url:here,values:values}))}catch(x){}}location.replace('/desk');return true}
var timer=setInterval(function(){if(check())clearInterval(timer)},1000);
addEventListener('pageshow',check);document.addEventListener('visibilitychange',check);
document.addEventListener('submit',function(e){if(check()){e.preventDefault();e.stopImmediatePropagation()}},true);
})();</script>`;

function pinPageMs(): number | undefined {
  try {
    return getContext<AppEnv>().get('pinPageMs');
  } catch {
    return undefined;
  }
}

export const TabletShell: FC<{ title: string; right?: Child; home?: boolean; homeHref?: string; help?: boolean; children?: Child }> = ({ title, right, home = true, homeHref = '/desk', help = true, children }) => (
  <div class="tablet">
    <header class="topbar">
      <div>
        {home ? (
          <a class="home btn btn-sm" href={homeHref}><span aria-hidden="true">‹</span> Desk home</a>
        ) : (
          <span class="row"><img src="/logo.jpg" alt="Rain Moth Gallery" style="width:40px;height:40px;object-fit:contain" /><span class="eyebrow">Front desk</span></span>
        )}
      </div>
      <div class="title">{title}</div>
      <div class="right">{right}{help ? <a class="help btn btn-sm" href="/desk/guides">Help</a> : null}</div>
    </header>
    {children}
    {pinPageMs() === undefined ? null : raw(pinTimeout(pinPageMs()!))}
  </div>
);

export const Steps: FC<{ total: number; at: number }> = ({ total, at }) => (
  <div class="steps" style={`grid-template-columns:repeat(${total},minmax(0,1fr))`} role="img" aria-label={`Step ${at} of ${total}`}>
    {Array.from({ length: total }, (_, i) => <span class={i < at ? 'on' : ''} />)}
  </div>
);

export const PinPad: FC<{ action: string; title: string; sub: string; error?: string | null; demo: boolean; hidden?: Record<string, string | number>; children?: Child }> = ({ action, title, sub, error, demo, hidden, children }) => (
  <div class="tablet-center">
    <div class="center">
      <h1>{title}</h1>
      <p class="muted">{sub}</p>
      {error ? <div class="notice notice-warn">{error}</div> : null}
      <form method="post" action={action} class="stack" id="pinform">
        <input type="hidden" name="pin" id="pin" />
        {Object.entries(hidden ?? {}).map(([k, v]) => <input type="hidden" name={k} value={String(v)} />)}
        <div class="pin-dots" aria-hidden="true">{[0, 1, 2, 3].map((i) => <span data-i={i} />)}</div>
        <div class="pinpad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'Del'].map((k) => (
            <button type="button" data-k={k} aria-label={k === 'Del' ? 'Del, delete last digit' : k === 'Clear' ? 'Clear PIN' : k}>{k}</button>
          ))}
        </div>
        <noscript><input name="pin" inputmode="numeric" maxlength={4} placeholder="PIN" /><button class="btn btn-primary">Continue</button></noscript>
      </form>
      {demo ? <p class="small muted">Demo mode: any 4 digits work.</p> : null}
      {children}
      {raw(`<script>(function(){var f=document.getElementById('pinform'),p=document.getElementById('pin'),d=f.querySelectorAll('.pin-dots span');function r(){d.forEach(function(s,i){s.className=i<p.value.length?'on':''})}f.querySelectorAll('.pinpad button').forEach(function(b){b.onclick=function(){var k=b.dataset.k;if(k==='Del')p.value=p.value.slice(0,-1);else if(k==='Clear')p.value='';else if(p.value.length<4)p.value+=k;r();if(p.value.length===4)f.submit()}})})();</script>`)}
    </div>
  </div>
);

// ---------- Committee ----------
/** The committee menu: one item per job. */
export type CommitteeSection = 'To do' | 'Roster' | 'People' | 'Artists and stock' | 'Money' | 'Records' | 'Settings';
const COMMITTEE_NAV: [CommitteeSection, string][] = [
  ['To do', '/committee'], ['Roster', '/committee/roster'], ['People', '/committee/people'], ['Artists and stock', '/committee/stock'],
  ['Money', '/committee/money'], ['Records', '/committee/records'], ['Settings', '/committee/settings'],
];
/** Tabs under each menu item. */
const COMMITTEE_TABS: Partial<Record<CommitteeSection, [string, string][]>> = {
  Roster: [['Calendar', '/committee/roster'], ['Website', '/website']],
  People: [['Everyone', '/committee/people'], ['Members', '/committee/members'], ['Friends of the Rain Moth', '/committee/people/friends'], ['Phone list', '/committee/people/phone-list'], ['Tablets', '/committee/people/tablets']],
  'Artists and stock': [['Stock', '/committee/stock'], ['Applications', '/committee/applications'], ['Shop items', '/committee/settings/shop']],
  Records: [['Maintenance and incidents', '/committee/records'], ['Reports', '/committee/reports'], ['Registers', '/committee/registers'], ['Register of members', '/committee/members/register'], ['Change history', '/committee/settings/history']],
};
/** Who a menu item or tab is for. Anything not listed is for everyone on the committee. */
const NAV_NEEDS: Record<string, string[]> = {
  'Artists and stock': ['stock.manage', 'applications'],
  Money: ['money.view'],
  Records: ['committee.edit', 'reports.manage', 'registers', 'incidents.view', 'child_safety.view'],
  Settings: ['settings.edit', 'roles.edit', 'money.edit'],
  Applications: ['applications'],
  Registers: ['registers'],
  Tablets: ['people.manage'],
  Website: ['committee.edit', 'website.edit', 'website.publish'],
};
function allowedNav(name: string): boolean {
  const need = NAV_NEEDS[name];
  if (!need) return true;
  try {
    const c = getContext<AppEnv>();
    const mine = permissionsOf(c.get('person'), c.get('settings'));
    return need.some((p) => mine.has(p));
  } catch {
    return true;
  }
}

/** A form that stays closed until someone presses its button (for example "Add a member"). */
export const AddForm: FC<{ title: string; id?: string; open?: boolean; children?: Child }> = ({ title, id, open, children }) => (
  <details class="add-form" id={id} open={open}><summary class="btn">{title}</summary><div class="stack">{children}</div></details>
);

export const CommitteeShell: FC<{ active: CommitteeSection; tab?: string; wide?: boolean; children?: Child }> = ({ active, tab, wide, children }) => {
  const tabs = COMMITTEE_TABS[active]?.filter(([n]) => allowedNav(n));
  return (
    <>
      <header class="site-header">
        <div class="inner">
          <a href="/committee" class="row" style="text-decoration:none"><img src="/logo.jpg" alt="Rain Moth Gallery" style="width:48px;height:48px;object-fit:contain" /><span class="eyebrow">Committee</span></a>
          <button type="button" class="btn btn-sm menu-button" aria-expanded="false" aria-controls="committee-menu" onclick="var o=this.getAttribute('aria-expanded')!=='true';this.setAttribute('aria-expanded',o);document.getElementById('committee-menu').classList.toggle('open',o)">Menu</button>
          <nav aria-label="Committee sections" id="committee-menu">
            {COMMITTEE_NAV.filter(([n]) => n === active || allowedNav(n)).map(([n, h]) => <a href={h} aria-current={n === active ? 'page' : undefined}>{n}</a>)}
          </nav>
          <OtherAreas />
        </div>
        <div class="subnav">
          <div class="inner">
            <nav aria-label={`${active} pages`} class="tabs">{(tabs ?? []).map(([n, h]) => <a href={h} aria-current={n === tab ? 'page' : undefined}>{n}</a>)}</nav>
            <form method="get" action="/committee/search" class="header-search" role="search">
              <label class="visually-hidden" for="committee-search">Find a person or item</label>
              <input id="committee-search" name="q" placeholder="Find a name or number" autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" />
              <button class="btn btn-sm">Find</button>
            </form>
          </div>
        </div>
      </header>
      <main class={wide ? 'page wide' : 'page'}>{children}</main>
      {raw(`<script>(function(){function o(){var d=location.hash&&document.getElementById(location.hash.slice(1));if(d&&d.tagName==='DETAILS')d.open=true}addEventListener('hashchange',o);o()})();</script>`)}
    </>
  );
};

/** Committee header: links to the person's other areas (volunteer, artwork). */
const OtherAreas: FC = () => {
  const others = myAreas().filter((a) => a !== 'committee');
  return <span class="row" style="gap:8px">{others.map((a) => <a class="btn btn-sm" href={AREA_HOME[a]}>{a === 'volunteer' ? 'My volunteer page' : 'My artwork'}</a>)}</span>;
};

export const Pill: FC<{ color: 'red' | 'olive' | 'mustard' | 'cream' | 'grey' | 'dark'; children?: Child }> = ({ color, children }) => <span class={`pill pill-${color}`}>{children}</span>;

export const Choices: FC<{ name: string; options: string[]; cols: number; selected?: string | null; required?: boolean }> = ({ name, options, cols, selected, required }) => (
  <div class="choices" style={`grid-template-columns:repeat(${cols},minmax(0,1fr))`}>
    {options.map((o) => (
      <label class="choice">
        <input type="radio" name={name} value={o} checked={selected === o} required={required} />
        <span>{o}</span>
      </label>
    ))}
  </div>
);

export const MoneyInput: FC<{ name: string; label: string; value?: string; hint?: string; required?: boolean; say?: string }> = ({ name, label, value, hint, required, say }) => (
  <label class="field">
    {label}
    <span class="money"><span>$</span><input name={name} inputmode="decimal" value={value} autocomplete="off" required={required} data-say={say} /></span>
    {hint ? <span class="hint">{hint}</span> : null}
  </label>
);

export const Done: FC<{ title: string; text: string; children?: Child }> = ({ title, text, children }) => (
  <div class="tablet-center">
    <div class="center">
      <div class="done-icon" aria-hidden="true">✓</div>
      <h1>{title}</h1>
      <p>{text}</p>
      {children}
    </div>
  </div>
);

/**
 * Photo of a receipt (or anything else). "Take a photo" uses the device camera:
 * a live camera view opens in the page (front camera first, because the desk tablet is mounted on a stand).
 * "Choose a saved photo" picks an existing picture. A preview shows what will be saved.
 */
export const PhotoInput: FC<{ name: string; label: string; required?: boolean; kept?: boolean }> = ({ name, label, required, kept }) => {
  const id = `photo-${name}`;
  return (
    <div class="photo-input stack" data-photo>
      <span class="field-label" id={`${id}-label`}>{label}</span>
      <input type="file" id={id} name={name} accept="image/*" capture="user" required={required && !kept} class="visually-hidden" aria-labelledby={`${id}-label`} />
      {kept ? <div class="notice notice-ok photo-kept">Photo added ✓</div> : null}
      <div class="photo-buttons row">
        <button type="button" class={kept ? 'btn btn-big' : 'btn btn-primary btn-big'} data-act="camera"><span aria-hidden="true">📷︎</span> Take a photo</button>
        <label for={id} class="btn btn-big">Choose a saved photo</label>
      </div>
      <div class="photo-camera stack" hidden>
        <video playsinline autoplay muted aria-label="Camera view" />
        <p class="center">Hold the receipt up to the camera, flat and filling the box.</p>
        <div class="row"><button type="button" class="btn btn-primary btn-big grow" data-act="snap">Take picture</button><button type="button" class="btn btn-big" data-act="switch" hidden>Switch camera</button><button type="button" class="btn btn-big" data-act="cancel">Cancel</button></div>
      </div>
      <div class="photo-preview row" hidden>
        <img alt="The photo that will be saved" />
        <div class="stack"><b>Photo added ✓</b><button type="button" class="btn" data-act="retake">Take it again</button></div>
      </div>
      <p class="notice notice-warn photo-error" role="alert" hidden />
    </div>
  );
};

/** Script for PhotoInput — include once on any page that uses it. */
export const PhotoScript: FC = () => raw(`<script>(function(){
// The desk tablet is mounted on a stand, so the FRONT (screen-side) camera is used by default.
// "Switch camera" cycles through the cameras; the choice is remembered on this device.
var KEY='rm-photo-camera';
function remembered(){try{return localStorage.getItem(KEY)}catch(e){return null}}
function remember(id){try{localStorage.setItem(KEY,id)}catch(e){}}
document.querySelectorAll('[data-photo]').forEach(function(w){
  var input=w.querySelector('input[type=file]'),cam=w.querySelector('.photo-camera'),video=w.querySelector('video'),sw=w.querySelector('[data-act=switch]'),
      prev=w.querySelector('.photo-preview'),img=prev.querySelector('img'),btns=w.querySelector('.photo-buttons'),err=w.querySelector('.photo-error'),stream=null,cams=[],current=null;
  function stop(){if(stream){stream.getTracks().forEach(function(t){t.stop()});stream=null}}
  function close(){stop();cam.hidden=true}
  function show(file){if(!file){prev.hidden=true;btns.hidden=false;return}img.src=URL.createObjectURL(file);prev.hidden=false;btns.hidden=true;err.hidden=true;var k=w.querySelector('.photo-kept');if(k)k.hidden=true}
  function fail(m){err.textContent=m;err.hidden=false}
  function open(deviceId){
    stop();
    var v=deviceId?{deviceId:{exact:deviceId}}:{facingMode:{ideal:'user'}};v.width={ideal:1920};
    return navigator.mediaDevices.getUserMedia({video:v,audio:false}).then(function(s){
      stream=s;video.srcObject=s;cam.hidden=false;btns.hidden=true;err.hidden=true;
      var t=s.getVideoTracks()[0];current=t&&t.getSettings?t.getSettings().deviceId:null;
      return navigator.mediaDevices.enumerateDevices().then(function(d){
        cams=d.filter(function(x){return x.kind==='videoinput'});
        sw.hidden=cams.length<2;
        // First time: if the browser ignored "front", pick the camera labelled Front.
        if(!deviceId&&!remembered()){var f=cams.find(function(x){return /front|user|facetime/i.test(x.label)});if(f&&f.deviceId!==current)return open(f.deviceId)}
      });
    });
  }
  input.addEventListener('change',function(){show(input.files&&input.files[0])});
  w.addEventListener('click',function(e){var b=e.target.closest('[data-act]');if(!b)return;var a=b.dataset.act;
    if(a==='camera'){
      if(!(navigator.mediaDevices&&navigator.mediaDevices.getUserMedia)){input.click();return}
      open(remembered()).catch(function(){return open(null)}).catch(function(){fail('The camera could not be opened. Allow the camera when the tablet asks, or use “Choose a saved photo”.')});
    }
    if(a==='switch'&&cams.length>1){
      var i=cams.findIndex(function(x){return x.deviceId===current}),next=cams[(i+1)%cams.length];
      remember(next.deviceId);open(next.deviceId).catch(function(){fail('That camera could not be opened.')});
    }
    if(a==='snap'){
      var W=video.videoWidth,H=video.videoHeight;if(!W)return;
      var k=Math.min(1,1600/Math.max(W,H)),cv=document.createElement('canvas');
      cv.width=Math.round(W*k);cv.height=Math.round(H*k);cv.getContext('2d').drawImage(video,0,0,cv.width,cv.height);
      cv.toBlob(function(bl){var f=new File([bl],'receipt.jpg',{type:'image/jpeg'}),dt=new DataTransfer();dt.items.add(f);input.files=dt.files;close();show(f)},'image/jpeg',0.85);
    }
    if(a==='cancel'){close();btns.hidden=false}
    if(a==='retake'){input.value='';show(null)}
  });
  window.addEventListener('pagehide',stop);
});})();</script>`);
