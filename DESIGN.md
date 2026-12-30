# Design

## Who we design for

Gallery volunteers, mostly women over 60. Assume:

- reading glasses, or text set larger on their phone
- a phone or the front desk tablet, rarely a computer
- some are unsure with technology and worry about breaking something
- they may use a screen only once every few weeks, so nothing can rely on memory

Design every screen for someone using it for the first time, while a visitor waits.

## Rules

1. **The screen explains itself.** No instruction paragraphs. If a page needs them, redesign it:
   clearer headings, labels and buttons.
2. **One thing at a time.** One question or one job per step. Ask only what applies.
3. **One obvious next step.** One main button per screen. Back is always available.
4. **Big and easy to tap.** Buttons at least 56px high, with space between them. Never rely on
   hover, swiping, long presses or small icons.
5. **Easy to read.** Body text at least 17px, nothing under 16px. Dark text on a light background.
   It must still work with the phone's text size turned up.
6. **Words, not symbols.** Every button says what it does ("Add to calendar", not "+" or "Submit").
   Never use colour alone to mean something.
7. **Plain words**, the ones volunteers say. No system words or abbreviations.
8. **Phone first.** It must work at 390px wide. Stack items instead of squeezing them into columns,
   and never scroll sideways.
9. **Safe to try.** Say what will happen before anything is emailed, published or removed, and
   confirm afterwards that it happened. Offer a way to undo where possible.
10. **Mistakes are ours.** Keep what was typed, and say in plain words what to fix.
11. **Ask once.** Never make someone type the same thing twice. Fill in what is already known.
12. **Keep it short.** Show what is needed now. Menus must not push the page off the screen.

## Look

Use the colours, Poppins font and components already in `public/styles.css` and `src/views/ui.tsx`,
matching rainmoth.org. Add a new style only when nothing there will do.

## Before a screen is finished

- Check it at 390px wide, and again with the text enlarged.
- Could a new volunteer finish the job without being told how?
- Can any words be removed without losing meaning?
