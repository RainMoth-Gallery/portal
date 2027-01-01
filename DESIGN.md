# Design

## Who we design for

Gallery volunteers, mostly women over 60. Assume:

- reading glasses, or text set larger on their phone
- a phone or the front desk tablet, rarely a computer
- some are unsure with technology and worry about breaking something
- they may use a screen only once every few weeks, so nothing can rely on memory

Design every screen for someone using it for the first time, while a visitor waits.

**These rules cover every screen:** sign-in, volunteer, front desk, artists, members, public
pages, website editor, committee and settings, on a phone, tablet or computer.

## Rules

1. **The screen explains itself.** No instruction paragraphs. If a page needs them, redesign it:
   clearer headings, labels and buttons.
2. **One thing at a time.** One question or one job per step. Ask only what applies.
3. **One obvious next step.** One main button per screen. Back is always available and goes to
   the step before. A home or menu screen may instead offer several large choices, with at most
   one of them standing out.
4. **Big and easy to tap.** See [Tapping](#tapping). Never rely on hover, swiping, long presses or
   small icons.
5. **Easy to read.** See [Reading](#reading).
6. **Words, not symbols.** Every button says what it does ("Add to calendar", not "+" or "Submit").
   Never use colour alone to mean something.
7. **Plain words**, the ones volunteers say. No system words, codes or abbreviations. See
   [Words](#words).
8. **Phone first.** It must work at 390px wide. Stack items instead of squeezing them into columns,
   and never scroll sideways, including tables.
9. **Safe to try.** See [Confirming](#confirming).
10. **Mistakes are ours.** Keep what was typed, and say in plain words what to fix.
11. **Ask once.** Never make someone type the same thing twice. Fill in what is already known.
12. **Keep it short.** Show what is needed now. Menus must not push the page off the screen.

## Tapping

- Everything that can be tapped is **at least 48px high**, with at least 8px between neighbours.
- That includes buttons, links that act as buttons, Back, tabs, chips, fold-outs, table rows that
  open something, and fields. For tick boxes and radio buttons the whole row, label included, is
  the target.
- A link inside a sentence is the only exception.

## Reading

- **Nothing is smaller than 16px.** 16px is fine for buttons and secondary text.
- Set text sizes in `rem`, not `px`, so a phone's or browser's text-size setting is respected.
- Check every screen with text at **150% and 200%**. Nothing may be cut off, overlap or need
  sideways scrolling.
- Contrast is at least **4.5:1** for text, and **3:1** for large text (24px, or 19px bold) and for
  the borders of boxes, fields and buttons that can be tapped.

## Desk tablet

- Design for **1024x768, landscape**, and make sure nothing breaks in portrait.
- The main button and the way out are visible without scrolling.
- Every desk screen has **Help** one tap away. Help starts with a button to call the roster
  coordinator. Reporting something broken is a separate button.

## Shared tablet

- Show a person's private details only after their PIN.
- When a PIN runs out (10 minutes), a PIN-protected page returns to the desk home. Keep anything
  half typed so it can be picked up again. Other screens never change on their own.

## Confirming

- Use the confirm box that already exists (`data-confirm` in `src/views/ui.tsx`).
- **Always** confirm before anything is deleted or removed, before money is recorded as paid,
  refunded or cancelled, and before an email or the website is sent out. Say what will happen.
- Never choose the destructive option in advance, and never make it the main button.
- Afterwards, say that it happened. Offer Undo where possible.

## Saving by itself

Saving or moving on without a button is fine only when the thing is small and easy to undo (a
visitor count, with Undo) or when nothing is changed by it (a PIN entry after the fourth digit).
Say on screen that it was saved. Never for money, email, deleting or publishing.

## Empty, error and success screens

- **Empty:** say there is nothing here, and offer the next step if there is one.
- **Error:** say what to fix, next to where it is, and keep what was typed.
- **Success:** say what happened ("Sale finished"), then one button onwards.

## Words

One name for each thing, the same on the button, the page it opens and in emails.

| Say | Not |
| --- | --- |
| cover (someone covers your shift) | swap |
| picking up a sale | collection |
| Friends of the Rain Moth | newsletter list, mailing list |
| roster coordinator | admin |
| delete or remove, saying what | discard, revoke |

Add to this list when a new thing gets a name.

## Dates, times and money

- Dates: "Wednesday 30 December". In tight lists, "Wed 30 Dec". Add the year only when it is not
  this year. Never "30/12" (the phone's own date picker is the exception).
- Times: "10am to 1pm".
- Money: "$12.00".

## Look

Use the colours, Poppins font and components already in `public/styles.css` and `src/views/ui.tsx`,
matching rainmoth.org. Add a new style only when nothing there will do. If a component breaks a
rule here, fix the component.

For columns, use `.grid2`, `.grid3` or `.choices` and set `--cols`: they drop to fewer columns when
the text is large. Don't set `grid-template-columns` with a fixed count.

## Before a screen is finished

- Check it at 390px wide, and again with text at 150% and 200%. Check desk screens at 1024x768.
- Could a new volunteer finish the job without being told how?
- Can any words be removed without losing meaning?
