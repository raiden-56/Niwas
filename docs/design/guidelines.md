# Design guidelines: the Estate theme

How Niwas, the web app, looks, and the rules to follow when adding a screen. The tokens live in
`apps/web/src/app/globals.css`; every value below is the one in that file. If the two ever
disagree, the code is right and this page needs updating.

## 1. Direction

| | |
|---|---|
| Name | Niwas, Hindi for a home or residence. Set as a plain word in the interface font beside the key tag: capital N only, never all capitals, never with a tagline attached. |
| Product | One shared book where an owner, a property manager, a tenant and a vendor each see their part of rent and repairs. |
| Character | Assured, exact, a little stately. |
| World | The estate office: deeds, stamped receipts, brass key tags, ledgers ruled off at the total. |
| Moments | The night panel at the top of each home screen, the rent collection chart, and the receipt on the sign-in page. |
| Signature | A brass key tag. It is the logo mark and the marker beside the current page. |

Four ideas follow from that, and they settle most questions:

1. **The frame is quiet.** Navigation, cards, tables and forms use one grey ramp and one green. The
   content carries the interest.
2. **One night panel per screen.** The dark surface holds the figure the person opened the page
   for. A second one on the same screen cancels the first.
3. **Colour means something.** Green is the action and the thing being measured. Red, amber and
   blue are statuses. Brass is the key tag. Nothing is coloured for decoration.
4. **Numbers are the content.** Money and counts are set large, in tabular figures, in one format.

## 2. Colour

### Surfaces and text

| Token | Value | Use |
|---|---|---|
| `--paper` | `#f6f6f3` | The page. |
| `--surface` | `#ffffff` | Cards, tables, fields, menus. |
| `--sunken` | `#f0f0ec` | Read-only fields, the prefix of a money field, hover fills (mixed with the surface). |
| `--ink` | `#161a18` | Primary text. |
| `--ink-2` | `#49514d` | Secondary text: descriptions, labels of figures. |
| `--ink-3` | `#646d68` | Muted text: hints, table headers, meta. |
| `--rule` | `#e5e5e0` | Hairlines: card edges, row dividers. |
| `--rule-strong` | `#d0d1ca` | The edge of a secondary button, the rule above a total. |
| `--control-border` | `#858e88` | The edge of a text field or select. |

Three text roles, no more. If something needs to be quieter than `--ink-3`, it probably should not
be on the screen.

### Accent

| Token | Value | Use |
|---|---|---|
| `--accent` | `#14594a` | The primary button, links, the focus ring, the selected item. |
| `--accent-strong` | `#0e4338` | The primary button when hovered. |
| `--accent-ink` | `#ffffff` | Text on the accent. |
| `--accent-wash` | `#e5f0ec` | The selected item in a light menu. |

One primary button per view. A screen with two green buttons has not decided what it is for.

### Night

| Token | Value | Use |
|---|---|---|
| `--night` | `#0e1714` | The sidebar, the base of a night panel, the avatar. |
| `--night-2` | `#16221e` | The top of a night panel, a hovered sidebar item. |
| `--night-3` | `#1f2e29` | The current sidebar item. |
| `--night-ink` / `-2` / `-3` | `#f1f4f1` / `#aab6b0` / `#84918a` | The three text roles on night. |
| `--night-rule` | white at 9% | Hairlines on night. |

Depth on night comes from the three surface steps and hairlines, never from shadows or glows. The
only gradient in the product is the tone shift from `--night-2` to `--night` inside a night panel.
It stays inside one colour.

### Brass

| Token | Value | Use |
|---|---|---|
| `--brass` | `#b08235` | The key tag on a light surface, the marker on the phone tab bar, the stamp on the sign-in receipt. |
| `--brass-bright` | `#d2ab63` | The key tag and the marker on night, the focus ring on night. |

Brass is the signature, so it appears in those places and nowhere else. It is never a button, a
border, a badge or a chart colour.

### Status

| Meaning | Text | Background | Example |
|---|---|---|---|
| Good, done | `--ok` `#1d6943` | `--ok-wash` `#e3f1e9` | Paid, Active, Quotation received |
| Needs attention | `--warn` `#8a5a00` | `--warn-wash` `#f8eed6` | Waiting for approval, P2 urgent |
| Wrong, late | `--danger` `#a3301f` | `--danger-wash` `#fbe9e5` | Overdue, Rejected |
| In progress | `--info` `#25557a` | `--info-wash` `#e5eef5` | Work in progress, Reported |
| Neutral | `--neutral` `#49514d` | `--neutral-wash` `#ecece8` | Draft, P3 normal |

A status is always a word with a dot in front of it. The colour supports the word and never
replaces it.

### Chart

| Token | Value | Use |
|---|---|---|
| `--chart-mark` | `#17735e` (`#5fc7a5` on night) | The series that matters: rent collected, the meter fill. |
| `--chart-context` | `#8b958f` | What it is compared to: rent billed, as an outline. |

### Measured contrast

Computed from the values above with the WCAG 2 formula.

| Pair | Ratio | Needs |
|---|---|---|
| `--ink` on `--paper` | 16.2 | 4.5 |
| `--ink-2` on `--paper` | 7.6 | 4.5 |
| `--ink-3` on `--paper` / `--surface` / `--sunken` | 4.9 / 5.3 / 4.7 | 4.5 |
| White on `--accent` | 8.2 | 4.5 |
| `--accent` as link text on `--paper` | 7.6 | 4.5 |
| `--night-ink-2` on `--night` | 8.7 | 4.5 |
| `--night-ink-3` on `--night` / `--night-2` | 5.6 / 5.0 | 4.5 |
| Status text on its wash (lowest: amber) | 5.1 | 4.5 |
| `--control-border` on `--surface` | 3.4 | 3 |
| `--chart-mark` / `--chart-context` on `--surface` | 5.8 / 3.1 | 3 |
| `--brass` on `--paper` | 3.2 | 3 |
| `--brass-bright` on `--night` | 8.5 | 3 |

When a colour changes, recompute its row before merging.

## 3. Type

| Family | Token | Where |
|---|---|---|
| Geist | `--font` | Everything in the interface, including all figures. |
| Newsreader | `--font-display` | Page titles (`h1`), the sign-in headline, the organization's name at the head of a receipt. Nothing else. |
| Geist Mono | `--font-mono` | Chart axes, phone numbers and codes that are read character by character. |

All three are bundled with the app from `@fontsource-variable` packages, so no request leaves the
site and the content security policy stays at `font-src 'self'`. The Latin Extended subset is
included because it carries the rupee sign.

| Token | Size | Use |
|---|---|---|
| `--text-xs` | 12px | Table headers, badges, the note under a figure. |
| `--text-sm` | 13px | Hints, meta lines, field labels. |
| `--text-md` | 15px | Body text and controls. |
| `--text-lg` | 17px | Section headings, the figures along the bottom of a night panel. |
| `--text-xl` | 24px | The figure in a chart heading, a receipt's organization name. |
| `--text-2xl` | 32px | Page titles; the headline figure on a phone. |
| `--text-3xl` | 44px | The headline figure of a night panel. |

Tables are set at 14px, one step under body text, because they are read across many columns.

Rules:

- **Weights are 400, 500 and 600.** 500 is the usual emphasis. 600 is for section headings and
  totals. Nothing is heavier.
- **Hierarchy comes from size and colour**, then weight.
- **Sentence case everywhere.** No capitals with wide letter-spacing.
- **Figures are tabular** (`font-variant-numeric: tabular-nums`, or the `.num` class) wherever
  they sit in a column or change in place.
- **One money format:** the rupee sign, Indian digit grouping, two decimals (`₹4,75,000.00`).
  The chart axis is the one exception (`₹4L`), because it is a scale and not a ledger.
- **Tight letter-spacing only on display sizes** (32px and up). Small text is never tightened.
- **No italics for emphasis.**

## 4. Space and layout

Everything sits on a 4px grid.

| Token | `--s1` | `--s2` | `--s3` | `--s4` | `--s5` | `--s6` | `--s7` | `--s8` |
|---|---|---|---|---|---|---|---|---|
| Value | 4 | 8 | 12 | 16 | 24 | 32 | 48 | 64 |

Space shows grouping: the gap inside a group is always smaller than the gap between groups.
Sections on a page are 32px apart, a section heading is 16px above its body, rows inside a card
are separated by a hairline.

### The frame

| Part | Size |
|---|---|
| Sidebar | 248px, night, from 960px wide and up |
| Sidebar rows | 36px tall, 2px apart, icon 18px, section labels 24px above and 8px below |
| Top bar | 64px, sticky, the page colour at 88% with a blur behind |
| Content | The full width of the window beside the sidebar, with no cap; side padding 16px on a phone, 24px from 640px, 32px from 960px, 40px from 1440px |
| Phone tab bar | 60px, up to four destinations and "More" |

### Breakpoints

| Width | What changes |
|---|---|
| under 480px | Header buttons take the full width; the person's name collapses to the avatar. |
| 640px | Filters sit in a row; cards get 24px padding. |
| 720px | Stat tiles go three across; the night panel gets 32px padding and its 44px figure. |
| 960px | The sidebar replaces the phone tab bar; sign-in splits in two. |
| 1100px | A home screen's top row splits two thirds to one third. |
| 900px to 1479px | On a detail screen the panels of things you can do sit side by side across the top. |
| 1360px | Maintenance and work-order pages get their side column; a vendor's job and quotation sit side by side. |
| 1480px | Other detail screens move "what you can do" to a column on the right (340px to 400px). |

Some layouts answer to their own width, not the window's, so they behave the same on a full page
and inside a column: a form's two groups of fields sit side by side from 1120px of form width, an
action panel lays its buttons in a row from 560px, and the tenant's pay panel splits in two from
720px.

### Width

Every screen uses the whole window. Nothing is centred in a narrow column and no page has a
maximum width. What keeps a wide screen readable is the layout inside it:

- Facts flow into as many columns as fit, four at most.
- A form's fields are split into two groups that sit side by side when there is room, so an input
  is never wider than it needs to be.
- Running text (page introductions, section descriptions, prose) stays within 70 to 75 characters.
- A short ledger of figures, such as a work order's amounts, keeps its own width (420px) so a
  label and its figure are not pulled apart.

### Screen patterns

**Home screen.** Title, then the top row: the night panel on the left (two thirds) and a short
list of supporting figures on the right (one third). Below it, the list of things waiting on the
person, then anything historical. Owner: collected this month, with a meter and three supporting
figures. Manager: the maintenance queue as four counts. Tenant: the rent that is due, with the
button to pay it, beside the lease.

**List screen.** Title with the one primary action on the right, a row of filters, then one table
or row list in a card. An empty list says what will appear and offers the action that creates the
first item.

**Detail screen.** A back link, the reference above the title, status badges beside it. Then
"What you can do", the only place on the page where things are changed, then facts, then history.
In the markup the action panels come first, inside `.split-side`, so a keyboard reaches them
before the content. Up to 1479px they run across the top and the content below has the whole
window; from 1480px they are a column on the right.

**Form screen.** One card across the window. Fields are in two groups (`.form-wide` around
`.form-cols`): stacked on a phone and an ordinary laptop, side by side once the form is 1120px
wide. Labels above fields, hints below, the primary button first and Cancel beside it.

**Sign-in.** Two halves from 960px: the night panel with the headline and a rent receipt on the
left, the form on the right. On a phone the panel folds to a short band above the form.

## 5. Shape and depth

| Token | Value | Use |
|---|---|---|
| `--radius-sm` | 6px | Badges, sidebar rows, small buttons inside lists. |
| `--radius` | 10px | Buttons, fields, notices. |
| `--radius-lg` | 14px | Cards, tables, menus. |
| `--radius-xl` | 20px | The night panel and the card beside it. |

Radii nest: an inner radius is the outer one minus the padding between them, and never under 4px.
Buttons and fields share one radius, so a row of controls reads as one line. Not everything is a
pill; only the avatar and the status dot are round.

| Token | Use |
|---|---|
| `--hairline` | The edge of every card, and the line between rows. |
| `--shadow-sm` | Cards, tables, fields, buttons at rest. |
| `--shadow-md` | The action panel, the night panel. |
| `--shadow-lg` | Things that float: menus, the notification list. |

Shadows are neutral, soft and small. No coloured shadows, no glows.

## 6. Components

Shared components are in `apps/web/src/components/ui`. Use them before writing new styles.

| Component | Notes |
|---|---|
| `Button`, `ButtonLink` | `primary` (one per view), `secondary` (default), `danger` (outlined red, for destructive actions), `quiet` (a text link). 40px tall; `sm` is 32px, and 40px on touch screens. A press scales to 98%. |
| `TextField`, `SelectField`, `MoneyField`, `TextAreaField`, `CheckboxField`, `RadioGroupField` | Text controls are 40px tall, with the label above and the hint or error below. Focus turns the border green and opens a soft ring. |
| `Badge`, `StatusBadge` | A dot and a word. Tone from the status table above. Take the label from `lib/labels.ts`, never a raw status code. |
| `Notice` | A sentence or two the person must read before acting. Same five tones. |
| `DataTable`, `TableFrame` | A card with a quiet header, 14px rows, hover fill, numbers right-aligned in tabular figures, a firm rule above totals. Scrolls sideways inside its own frame on a narrow screen. |
| `RowList` | A card of rows for things with a title, one or two meta lines and a status on the right. The whole row is the link. |
| `Stat`, `StatGrid` | A label, a figure and what it compares to. No icons, sparklines or mini charts in a tile. |
| `Card`, `Section`, `PageHeader`, `PageBody` | The page skeleton. `PageBody` gives the one entrance animation. |
| `Facts` | Label and value pairs in two or three columns. |
| `Timeline` | Events oldest first. The latest one is filled in green. |
| `ActionPanel` | "What you can do" on a detail screen. |
| `EmptyState`, `ErrorState`, `Loading` | A dashed frame, the reason in plain words, one action. |
| `BrandMark`, `initials` | The key tag, and the two letters in an avatar. |

Dashboard pieces are in `apps/web/src/features/dashboard/Panels.tsx`: `Hero` (the night panel),
`HeroFigure`, `Meter`, `HeroFacts`, `Queue`, `Glance` and `DashboardTop`.

### The night panel and `.on-dark`

Add the `on-dark` class to any dark container. It redefines the ordinary token names (`--ink`,
`--surface`, `--rule`, `--accent`, the status colours) for everything inside, so a button, badge
or link placed there needs no styles of its own. On night the primary button becomes off-white
with dark text, and the green moves to the meter or the chart.

### The collection chart

One column per month. Billed is the outline, collected fills it, so the gap at the top is what is
still owed. Collected is the only colour. Pointing at a month, or reaching it with the Tab key,
reads its figures into the heading and steps the other months back. The table under the chart
gives the same figures, so nothing depends on hovering or on telling two colours apart.

For any new chart: one main chart per screen, one accent, a muted grid, mono axis labels, and a
table of the same data. Pick the form for the job: a trend is a line, a comparison is columns, a
single goal is one bar.

## 7. Icons

Icons come from `lucide-react`, at 18px with a 1.5 stroke (16px inside buttons and links). An icon
takes the colour of the text beside it and never has a colour of its own. They are used in
navigation and beside a few actions; a card title or a section heading does not get one. No
emoji anywhere in the interface.

Each destination has one icon, declared with it in `apps/web/src/lib/roles.ts` and mapped in
`AppShell.tsx`.

## 8. Motion

| Token | Value | Use |
|---|---|---|
| `--ease` | `cubic-bezier(0.22, 1, 0.36, 1)` | Every transition. |
| `--t-fast` | 140ms | Hover and press feedback. |
| `--t-menu` | 180ms | A menu opening; the chart stepping months back. |
| `--t-enter` | 360ms | The page content arriving. |

- A hover is a change of colour or fill. A press is a 2% scale down. A menu fades in and rises
  8px from where it opens. Page content does the same, once, on arrival.
- Only colour, background, border, opacity and transform are animated, and each transition names
  what it animates.
- Nothing loops, bounces, or moves on its own.
- With "reduce motion" set in the operating system, all of it is switched off.

## 9. Words

- Titles name the thing: "Dashboard", "Invoice INV-2026-000006". No greetings.
- Buttons say what happens: "Pay ₹25,000.00", "Add property", "Send code".
- Short labels end without a full stop. Sentences in hints and notices keep theirs.
- No exclamation marks.
- A figure says what it compares to: "95% of ₹5,00,000.00 billed", "2 vacant · 10 properties".
- Dates read "5 Dec 2026"; times use the 12-hour clock; recent events read "36 minutes ago".

## 10. Accessibility

- Text meets 4.5:1 and control edges, chart marks and the key tag meet 3:1 (table in section 2).
- Every interactive element shows a 2px focus ring: green on light surfaces, brass on night.
- Nothing is told by colour alone: statuses are words, links in running text are underlined, the
  chart has a table, the meter has a text alternative.
- Controls are 40px tall (small buttons are 32px with a mouse and 40px on a touch screen), and the
  phone tab bar is 60px.
- Fields are 16px on phones, so the browser does not zoom when one takes focus.
- Windows high-contrast mode (`forced-colors`) is handled for the night panel, the meter and the
  chart.
- Every screen works from the keyboard. "Skip to content" is the first stop. A menu opens on Enter,
  closes on Escape and hands focus back to its button; the phone "More" menu takes focus when it
  opens. Opening an action moves focus to its title, and Cancel returns it to the button. A form
  sent with mistakes moves focus to the first field that needs attention.
- Whatever takes focus scrolls clear of the sticky top bar and the phone tab bar
  (`scroll-padding` on the page).
- Paper is black on white with the sidebar, top bar, buttons and links-as-actions left out
  (`.no-print`). A receipt and an invoice carry a letterhead (`.print-letterhead`: the organization
  and who it is for). A heading stays with what follows it, and a section, a table row or a fact is
  never cut across two pages.
- The night panel is a labelled region, and the sign-in receipt is an illustration hidden from
  screen readers.

## 11. Do and do not

| Do | Do not |
|---|---|
| Use a token for every colour, size and radius. | Write a hex value or a one-off pixel size in a component. |
| Keep one night panel and one primary button per screen. | Add a second dark panel or a second green button to make something stand out. |
| Put a new figure in the list beside the panel, or in a stat tile. | Add an icon, a sparkline or a coloured background to a tile. |
| Use a status word with its dot. | Colour a row, a number or a border to signal status. |
| Keep brass to the key tag and the marker. | Use brass for buttons, borders, badges or charts. |
| Set money in Geist, tabular, in the one format. | Put figures in the serif, or mix `₹50,000` with `₹50,000.00`. |
| Take depth from hairlines and the three shadows. | Add gradients between colours, glows or coloured shadows. |
| Give a new chart a table of the same data. | Rely on hover to reveal a value. |

## 12. Adding a screen

1. Start from `PageBody` and `PageHeader`. The title is the name of the thing.
2. Pick the pattern in section 4 that fits: home, list, detail or form.
3. Build with the shared components. If a style is missing, add it to the feature's CSS module
   using tokens only.
4. Check it at 375px, 1024px and 1440px, with the keyboard alone, and with a long name and an
   empty list.
5. If you introduce a colour, add its contrast to the table in section 2.

## 13. Credits

- The audit method behind this theme is **unslop** by Damir Sokolovsky
  ([@heydamir](https://x.com/heydamir)), licensed under CC BY 4.0.
- Typefaces: Geist and Geist Mono, and Newsreader, each under the SIL Open Font License 1.1.
- Icons: Lucide, under the ISC license.
