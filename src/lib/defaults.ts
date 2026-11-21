// Default settings. These only seed a new portal — every value is edited by the committee
// on the Settings page and stored in the `settings` table. Nothing here is fixed behaviour.

export type ShiftDef = { id: string; label: string; start: string; end: string; volunteers: number };
export type DayHours = { open: boolean; shifts: ShiftDef[] };

const twoShifts = (vols = 1): ShiftDef[] => [
  { id: 'am', label: '10–1', start: '10:00', end: '13:00', volunteers: vols },
  { id: 'pm', label: '1–4', start: '13:00', end: '16:00', volunteers: vols },
];

export const DEFAULTS = {
  gallery: {
    name: 'Rain Moth Gallery',
    organisation: 'Waikerie Community Arts Centre Inc.',
    address: '',
    phone: '',
    email: 'volunteers@rainmoth.org',
    website: 'https://rainmoth.org',
    logo_url: '/logo.jpg',
    timezone: 'Australia/Adelaide',
    coordinator_phone: '',
  },
  // index 0 = Sunday
  hours: [
    { open: true, shifts: twoShifts() },
    { open: false, shifts: [] },
    { open: false, shifts: [] },
    { open: true, shifts: twoShifts() },
    { open: true, shifts: twoShifts() },
    { open: true, shifts: twoShifts() },
    { open: true, shifts: twoShifts() },
  ] as DayHours[],
  roster: {
    signup_weeks_ahead: 6,
    drop_days_before: 3,
    monthly_email_day: 20,
    urgent_email_hour: 9,          // day before an empty shift
    reminder_email_hour: 9,        // day before a booked shift
    not_opened_minutes: 15,
    lone_volunteer_minutes: 30,
    require_induction_for_solo: true,
  },
  money: {
    float_cents: 15000,
    default_commission_pct: 25,
    petty_cash_limit_cents: 5000,
    cash_difference_flag_cents: 500,
    voucher_months: 12,
    currency: 'AUD',
  },
  item_numbers: { prefix: 'RM-', digits: 4, next: 1, voucher_prefix: 'GV-', voucher_next: 1 },
  visitors: {
    origins: ['Waikerie', 'Riverland', 'Rest of SA', 'Interstate', 'Overseas'],
    reasons: ['Gallery', 'Visitor info', 'Shop', 'Workshop'],
    group_sizes: [1, 2, 3, 4, 5, 6],
    enquiries: ['Directions', 'Accommodation', 'Attractions', 'Events', 'Other'],
  },
  checklists: {
    open: [
      { title: 'Read notes from the last shift', text: 'Check the handover notes before you open.', photo: '', ask: '' },
      { title: 'Turn off the alarm', text: 'The keypad is just inside the back door. Ask the roster coordinator for the code — it is not kept in the portal.', photo: '', ask: '' },
      { title: 'Lights and music on', text: 'Switch panel behind the front desk, all switches up.', photo: '', ask: '' },
      { title: 'Check the cash float', text: 'Count the float in the cash tin.', photo: '', ask: 'float' },
      { title: 'Open the doors', text: 'Unlock the front door, turn the sign to OPEN and put the A-frame out.', photo: '', ask: '' },
    ],
    close: ['Lights off', 'Back door locked', 'Cash tin in the safe', 'Alarm on', 'Front door locked'],
  },
  alerts: {
    // Role names (see `roles`) or email addresses. Each alert goes to everyone with that role.
    not_opened: ['roster_coordinator'],
    lone_volunteer: ['roster_coordinator'],
    incidents: ['president', 'secretary'],
    maintenance: ['committee'],
    child_safety: ['child_safe_officer', 'president'],
    banking: ['treasurer'],
    committee_messages: ['committee'],
    applications: ['committee'],
  },
  // Roles → permissions. Add roles here without code changes.
  roles: {
    volunteer: ['roster.self', 'messages', 'guides'],
    committee: ['roster.self', 'messages', 'guides', 'committee.view', 'committee.edit', 'roster.manage', 'people.manage', 'stock.manage', 'sales.fix', 'applications', 'registers', 'settings.edit', 'reports.manage'],
    treasurer: ['money.view', 'money.edit', 'banking', 'bank.details'],
    president: ['incidents.view', 'child_safety.view'],
    secretary: ['incidents.view'],
    roster_coordinator: ['roster.manage', 'committee.view'],
    child_safe_officer: ['child_safety.view', 'registers'],
    website_editor: ['website.edit'],
    artist: ['artist.self'],
  } as Record<string, string[]>,
  guides: { drive_subfolder: 'Guides', categories: ['Opening & closing', 'Sales & money', 'Artworks', 'Visitor info', 'Emergencies'], must_read_reminder_days: 7 },
  workshops: { default_places: 10, default_price_cents: 3000, keep_children_details_months: 6 },
  privacy: { visitors_months: 84, incidents_months: 84, mailing_list_note: 'Yes, Rain Moth Gallery can email me about exhibitions and events. You can unsubscribe at any time.', applications_months: 24 },
  induction: {
    steps: [
      { id: 'details', title: 'Your details', text: 'Phone and emergency contact' },
      { id: 'wwcc', title: 'Working With Children Check', text: 'Needed if you help at children’s workshops' },
      { id: 'guides', title: 'Read the must-read guides', text: 'About 15 minutes' },
      { id: 'shadow', title: 'Book a shadow shift', text: 'Work alongside an experienced volunteer' },
      { id: 'signoff', title: 'Committee sign-off', text: 'The committee confirms after your shadow shift' },
    ],
  },
  emails: {
    from_name: 'Rain Moth Gallery',
    from_address: 'volunteers@rainmoth.org',
    reply_to: 'volunteers@rainmoth.org',
    sign_in: { subject: 'Your sign-in link', body: 'Hi {{name}},\n\nTap this link on the phone you want to use:\n{{link}}\n\nIt works once and expires in 15 minutes.' },
    welcome: { subject: 'Welcome to the Rain Moth volunteer portal', body: 'Hi {{name}},\n\nYou have been added to the Rain Moth volunteer portal. Sign in here:\n{{link}}' },
    empty_shifts: { subject: '{{count}} shifts need a volunteer in {{month}}', body: 'These shifts still need someone:\n\n{{list}}\n\nPick a shift: {{link}}' },
    urgent: { subject: 'URGENT: nobody on {{when}}', body: '{{shift}} has nobody rostered. Without a volunteer the gallery cannot open.\n\nI can do it: {{link}}' },
    reminder: { subject: 'Reminder: your shift {{when}}', body: 'Hi {{name}},\n\nJust a reminder you are on {{shift}}. Thank you!' },
    swap: { subject: 'Can you swap {{shift}}?', body: '{{name}} is asking for a swap: {{shift}}. First to accept takes it.\n\n{{link}}' },
    not_opened: { subject: 'Gallery not opened — {{shift}}', body: 'Nobody has started {{shift}}. {{name}} is rostered.' },
    lone_volunteer: { subject: 'Has {{name}} finished their shift?', body: 'The gallery closed at {{close}} and {{name}} has not ended their shift. If you cannot reach them, please check the gallery.' },
    committee_flag: { subject: 'Committee: note from {{name}}', body: '{{body}}' },
    must_read: { subject: 'Please read: {{title}}', body: 'The committee has marked "{{title}}" as must-read.\n\n{{link}}' },
    weekly_digest: { subject: 'Rain Moth week in review', body: '{{digest}}' },
    application_received: { subject: 'Application received — {{call}}', body: 'Hi {{name}},\n\nThank you for applying for {{call}}. The committee will let you know by email.' },
    application_accepted: { subject: 'Your application — {{call}}', body: 'Hi {{name}},\n\nGood news — your application for {{call}} has been accepted. We will be in touch about drop-off dates.' },
    application_declined: { subject: 'Your application — {{call}}', body: 'Hi {{name}},\n\nThank you for applying for {{call}}. Unfortunately we are not able to include your work this time.' },
    artist_paid: { subject: 'Payment for your sold work', body: 'Hi {{name}},\n\nWe have paid {{amount}} for: {{items}}.' },
    collection_ready: { subject: 'Your artwork is ready to collect', body: 'Hi {{name}},\n\n{{item}} is ready to collect from {{date}}.' },
    consignment_receipt: { subject: 'Consignment receipt', body: 'Hi {{name}},\n\nThank you for your work. Items received:\n\n{{list}}' },
  },
  public_feed: { show_hours: true, show_closures: true, allowed_origins: ['https://rainmoth.org', 'https://www.rainmoth.org'] },
  // The one Google Drive folder the portal uses (paste the folder link in Settings). Never Drive root.
  google: { drive_folder_id: '' },
};

export type Settings = typeof DEFAULTS;
export type SettingsKey = keyof Settings;
