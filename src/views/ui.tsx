/** @jsxImportSource hono/jsx */
import type { Child, FC } from 'hono/jsx';
import { raw } from 'hono/html';

export const Layout: FC<{ title: string; access?: AccessInfo | null; children?: Child }> = ({ title, access, children }) => (
  <>
    {raw('<!doctype html>')}
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <title>{title} · Rain Moth volunteers</title>
        <link rel="icon" href="/favicon.png" />
        <link rel="stylesheet" href="/styles.css" />
      </head>
      <body>
        {children}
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
export const PhoneShell: FC<{ label: string; back?: string; footer?: Child; children?: Child }> = ({ label, back, footer, children }) => (
  <div class="phone">
    <header class="phone-header">
      {back ? <a class="back" href={back} aria-label="Back">‹</a> : <img src="/logo.jpg" alt="Rain Moth Gallery" style="width:44px;height:44px;object-fit:contain" />}
      <span class="eyebrow">{label}</span>
    </header>
    <main class="phone-main">{children}</main>
    {footer ? <footer class="phone-footer">{footer}</footer> : null}
  </div>
);

// ---------- Tablet ----------
export const TabletShell: FC<{ title: string; right?: Child; home?: boolean; children?: Child }> = ({ title, right, home = true, children }) => (
  <div class="tablet">
    <header class="topbar">
      <div>
        {home ? (
          <a class="home" href="/desk">‹ Desk home</a>
        ) : (
          <span class="row"><img src="/logo.jpg" alt="Rain Moth Gallery" style="width:40px;height:40px;object-fit:contain" /><span class="eyebrow">Front desk</span></span>
        )}
      </div>
      <div class="title">{title}</div>
      <div class="right">{right}</div>
    </header>
    {children}
  </div>
);

export const Steps: FC<{ total: number; at: number }> = ({ total, at }) => (
  <div class="steps" style={`grid-template-columns:repeat(${total},minmax(0,1fr))`} aria-label={`Step ${at} of ${total}`}>
    {Array.from({ length: total }, (_, i) => <span class={i < at ? 'on' : ''} />)}
  </div>
);

export const PinPad: FC<{ action: string; title: string; sub: string; error?: string | null; demo: boolean }> = ({ action, title, sub, error, demo }) => (
  <div class="tablet-center">
    <div class="center">
      <h1>{title}</h1>
      <p class="muted">{sub}</p>
      {error ? <div class="notice notice-warn">{error}</div> : null}
      <form method="post" action={action} class="stack" id="pinform">
        <input type="hidden" name="pin" id="pin" />
        <div class="pin-dots" aria-hidden="true">{[0, 1, 2, 3].map((i) => <span data-i={i} />)}</div>
        <div class="pinpad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'Del'].map((k) => (
            <button type="button" data-k={k} aria-label={k === 'Del' ? 'Delete last digit' : k === 'Clear' ? 'Clear PIN' : `Digit ${k}`}>{k}</button>
          ))}
        </div>
        <noscript><input name="pin" inputmode="numeric" maxlength={4} placeholder="PIN" /><button class="btn btn-primary">Continue</button></noscript>
      </form>
      {demo ? <p class="small muted">Demo mode: any 4 digits work.</p> : null}
      {raw(`<script>(function(){var f=document.getElementById('pinform'),p=document.getElementById('pin'),d=f.querySelectorAll('.pin-dots span');function r(){d.forEach(function(s,i){s.className=i<p.value.length?'on':''})}f.querySelectorAll('.pinpad button').forEach(function(b){b.onclick=function(){var k=b.dataset.k;if(k==='Del')p.value=p.value.slice(0,-1);else if(k==='Clear')p.value='';else if(p.value.length<4)p.value+=k;r();if(p.value.length===4)f.submit()}})})();</script>`)}
    </div>
  </div>
);

// ---------- Committee ----------
const COMMITTEE_NAV: [string, string][] = [
  ['Overview', '/committee'], ['Operations', '/committee/operations'], ['Applications', '/committee/applications'],
  ['Registers', '/committee/registers'], ['Volunteers', '/committee/volunteers'], ['Settings', '/committee/settings'],
];
export const CommitteeShell: FC<{ active: string; children?: Child }> = ({ active, children }) => (
  <>
    <header class="site-header">
      <div class="inner">
        <a href="/committee" class="row" style="text-decoration:none"><img src="/logo.jpg" alt="Rain Moth Gallery" style="width:48px;height:48px;object-fit:contain" /><span class="eyebrow">Committee</span></a>
        <nav aria-label="Committee sections">
          {COMMITTEE_NAV.map(([n, h]) => <a href={h} aria-current={n === active ? 'page' : undefined}>{n}</a>)}
        </nav>
        <a class="btn btn-sm" href="/">My volunteer page</a>
      </div>
    </header>
    <main class="page">{children}</main>
  </>
);

export const Pill: FC<{ color: 'red' | 'olive' | 'mustard' | 'cream' | 'grey' | 'dark'; children?: Child }> = ({ color, children }) => <span class={`pill pill-${color}`}>{children}</span>;

/** Onboarding tip. "Got it" hides it for this visit; "Don't show again" saves it to the volunteer. */
export const Tip: FC<{ id: string; title: string; text: string; hidden: boolean; back: string }> = ({ id, title, text, hidden, back }) =>
  hidden ? null : (
    <form method="post" action={`/tips/${id}`} class="tip no-print" role="note">
      <input type="hidden" name="back" value={back} />
      <span class="tag">Tip</span>
      <b>{title}</b>
      <p>{text}</p>
      <div class="row">
        <button class="later" name="mode" value="later">Got it</button>
        <button class="never" name="mode" value="never">Don't show again</button>
      </div>
    </form>
  );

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

export const MoneyInput: FC<{ name: string; label: string; value?: string; hint?: string; required?: boolean }> = ({ name, label, value, hint, required }) => (
  <label class="field">
    {label}
    <span class="money"><span>$</span><input name={name} inputmode="decimal" placeholder="0.00" value={value} autocomplete="off" required={required} /></span>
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
