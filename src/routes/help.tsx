/**
 * Built-in help for using the portal ("Using the portal" on How do I…?).
 * Written here, not by the committee, so it changes in the same commit as the screens it describes.
 * When you change a button label or rule on the phone, update the matching answer below.
 */
import type { Child } from 'hono/jsx';
import type { Settings } from '../lib/defaults';

export type HelpTopic = { id: string; q: string; words: string; body: (s: Settings) => Child; link?: { href: string; label: string } };

const coordinator = (s: Settings) => (s.gallery.coordinator_phone ? <>phone the roster coordinator on <a href={`tel:${s.gallery.coordinator_phone.replace(/\s/g, '')}`}>{s.gallery.coordinator_phone}</a></> : <>phone the roster coordinator</>);

export const HELP: HelpTopic[] = [
  {
    id: 'swap',
    q: 'Swap a shift with someone',
    words: 'swap change trade cover someone else can\'t make it',
    link: { href: '/my-shifts', label: 'Open My shifts' },
    body: (s) => (
      <>
        <ol>
          <li>On the home page tap <b>My shifts</b>.</li>
          <li>Find the shift and tap <b>Ask for a swap</b>.</li>
          <li>All volunteers get an email about it. The first person to tap <b>I can take it</b> gets the shift, and you get an email saying who took it.</li>
        </ol>
        <p>Until someone takes it, the shift is still yours. If nobody has taken it and you can't go, {coordinator(s)}.</p>
        <p>Changed your mind? Tap <b>Cancel swap request</b> on the same shift.</p>
        <h3>Taking someone else's shift</h3>
        <p>Open swap requests are listed under <b>Swap requests</b> at the top of My shifts. Tap <b>I can take it</b> and it's yours.</p>
      </>
    ),
  },
  {
    id: 'drop',
    q: "Drop a shift I can't do",
    words: 'drop cancel remove off sick can\'t come',
    link: { href: '/my-shifts', label: 'Open My shifts' },
    body: (s) => (
      <>
        <ol>
          <li>On the home page tap <b>My shifts</b>.</li>
          <li>Find the shift and tap <b>Drop shift</b>.</li>
        </ol>
        <p>You can drop a shift {s.roster.drop_days_before} or more days ahead. Closer to the day, tap <b>Ask for a swap</b> instead, or {coordinator(s)}.</p>
        <p>Dropping one of your regular shifts only drops that one date. Your regular shift carries on after it.</p>
      </>
    ),
  },
  {
    id: 'pickup',
    q: 'Pick up an extra shift',
    words: 'pick up add extra join shift sign up roster empty needs someone room',
    link: { href: '/roster', label: 'Open Pick up a shift' },
    body: () => (
      <>
        <ol>
          <li>On the home page tap <b>Pick up a shift</b>. It shows the shifts that still need someone.</li>
          <li>Tap a shift, check the day and time, then tap <b>Yes, put me on</b>.</li>
        </ol>
        <p>To join a shift that already has someone but has room for one more, tap <b>All shifts</b> at the top. Those shifts have a dashed outline and say "room for 1 more". Tap <b>Join</b>.</p>
        <p>New volunteers: until the committee signs you off, you can only pick shifts where an experienced volunteer is also on.</p>
      </>
    ),
  },
  {
    id: 'regular',
    q: 'Set a regular shift, or mark time away',
    words: 'regular every week fortnight holiday away leave pause',
    link: { href: '/my-shifts', label: 'Open My shifts' },
    body: (s) => (
      <>
        <h3>Regular shift</h3>
        <ol>
          <li>On the home page tap <b>My shifts</b> and scroll to <b>My regular shift</b>.</li>
          <li>Choose the day, the shift, how often and the start date, then tap <b>Save regular shift</b>.</li>
        </ol>
        <p>You're then put on the roster for those days automatically. Tap <b>Stop</b> next to it to end it.</p>
        <h3>Time away</h3>
        <ol>
          <li>In My shifts scroll to <b>Time away</b>.</li>
          <li>Enter the From and To dates (and a note if you like), then tap <b>Save</b>.</li>
        </ol>
        <p>Your regular shifts are paused for those dates. Regular shifts less than {s.roster.drop_days_before} days away stay on, so ask for a swap for those. Extra shifts you picked up yourself also stay on: drop or swap them separately.</p>
      </>
    ),
  },
  {
    id: 'emails',
    q: 'Choose which emails I get',
    words: 'email emails notifications stop unsubscribe too many reminders',
    link: { href: '/settings', label: 'Open My email settings' },
    body: () => (
      <>
        <ol>
          <li>On the home page tap <b>My email settings</b> (near the bottom).</li>
          <li>Untick the emails you don't want, then tap <b>Save</b>.</li>
        </ol>
        <p>You can also use the "To stop … emails" link at the bottom of any of those emails. It stops just that kind.</p>
        <p>Some emails always come: sign-in codes, membership and payment emails, and messages about your own shifts (for example when someone takes your swap).</p>
      </>
    ),
  },
  {
    id: 'home-screen',
    q: 'Put Rain Moth on my home screen',
    words: 'home screen icon app install shortcut phone',
    body: () => (
      <>
        <p>Then the portal opens like an app, already signed in.</p>
        <h3>iPhone</h3>
        <ol>
          <li>Open the portal in Safari.</li>
          <li>Tap the <b>Share</b> button (a square with an arrow).</li>
          <li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
        </ol>
        <p>The first time you open it from the icon you may need to sign in once more with the code.</p>
        <h3>Android</h3>
        <ol>
          <li>Open the portal in Chrome.</li>
          <li>Tap <b>Add to home screen</b> in the blue tip on the home page, or tap the <b>⋮</b> menu, then <b>Add to home screen</b>.</li>
        </ol>
      </>
    ),
  },
  {
    id: 'sign-in',
    q: "Sign in, or the code email didn't arrive",
    words: 'sign in log in login code email junk spam new phone password',
    body: (s) => (
      <>
        <ol>
          <li>Go to the portal and enter your email address.</li>
          <li>We email you a 6-number code. Type it in, or tap the link in the email.</li>
        </ol>
        <p>There's no password. Once you're in, you stay signed in on that phone for a year.</p>
        <h3>No email?</h3>
        <ul>
          <li>Look in your junk or spam folder. If it's there, mark it <b>Not junk</b> or <b>Not spam</b> and add <b>{s.emails.from_address}</b> to your contacts, so later emails reach your inbox.</li>
          <li>Still nothing after 5 minutes? Tap <b>Send a new code</b>. Only the newest code works.</li>
        </ul>
        <p>New phone? Just sign in the same way on it.</p>
      </>
    ),
  },
  {
    id: 'pin',
    q: 'Change my tablet PIN',
    words: 'pin tablet front desk forgot forgotten number',
    body: () => (
      <>
        <p>Your PIN is the 4 numbers you enter on the front desk tablet when you start or join a shift.</p>
        <ol>
          <li>On the tablet tap <b>Start shift</b> or <b>Join shift</b>, then your name.</li>
          <li>On the PIN screen tap <b>Change my PIN</b>. You'll need your current PIN.</li>
        </ol>
        <p>Easy PINs like 1234 or 1111 aren't allowed.</p>
        <p>Forgotten it? Ask a committee member to clear it. Next time you tap your name on the tablet you choose a new one.</p>
      </>
    ),
  },
  {
    id: 'membership',
    q: 'Pay or renew my membership',
    words: 'membership member pay renew subscription fee join bank transfer',
    link: { href: '/membership', label: 'Open Membership' },
    body: () => (
      <>
        <ol>
          <li>On the home page tap <b>Membership</b>. It shows whether you're paid up and until when.</li>
          <li>If it's due, it shows the amount and how to pay by bank transfer. Use your member number as the reference.</li>
        </ol>
        <p>You can also pay at the front desk by cash or card.</p>
        <p>Not a member yet? Tap <b>Apply to join</b> on the same page. The committee approves new members at its next meeting.</p>
      </>
    ),
  },
];

export const helpTopic = (id: string) => HELP.find((h) => h.id === id);

/** Topics matching a search, by question or keywords. */
export const searchHelp = (q: string) => {
  const t = q.trim().toLowerCase();
  if (!t) return HELP;
  return HELP.filter((h) => `${h.q} ${h.words}`.toLowerCase().includes(t) || t.split(/\s+/).some((w) => w.length > 2 && `${h.q} ${h.words}`.toLowerCase().includes(w)));
};
