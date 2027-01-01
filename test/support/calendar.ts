// Helpers for reading the roster's month calendar.
import type { Portal } from './portal';

export const page = async (t: Portal, query = '', person = 1) => (await t.as(person).get(`/committee/roster${query}`)).text();
/** One day of the big calendar. */
export const day = (html: string, label: string) => html.split(/<section class="cal-day/).find((x) => x.includes(`aria-label="${label}"`))?.split('</section>')[0] ?? '';
export const regular = (t: Portal, person = 2) => t.sqlite.exec(`INSERT INTO regular_shifts (id, person_id, weekday, slot, every_weeks, anchor_date) VALUES (${person}, ${person}, 6, 'am', 1, '2027-01-02')`);
