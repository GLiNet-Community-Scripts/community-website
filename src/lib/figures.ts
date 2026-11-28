/*
 * The figures from the anonymous reports on an advisory page: how many devices sent one, how
 * many show traces, the three charts and a few more. The report service works them out and
 * gives them in the "figures" part of its live.json; docs/figures.md in the repository of the
 * script is the contract. The advisory keeps the figures it last showed as its fallback
 * (guide.figures in the YAML). The page takes the live ones at build and again in the
 * reader's browser (scripts/figures-live.ts), and both go through what is here: the schema,
 * the checks, the values worked out from the figures, and how a placeholder is written out.
 *
 * zod/mini rather than zod, because this also runs in the browser: the full zod would add
 * some 450 kB to the page's script, zod/mini adds 25. Its schemas fit into the zod ones of
 * lib/advisories.ts.
 */
import * as z from 'zod/mini';
import { dayTime, fmt, stamp } from './format';

const Count = z.int().check(z.minimum(0));
const Some = z.int().check(z.minimum(1));
/** A time in UTC to the minute, as the report service writes it: 2026-11-28T12:56Z. */
const Minute = z.string().check(
  z.regex(/^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/, 'expected a time like 2026-11-28T12:56Z'),
  z.refine((s) => !Number.isNaN(Date.parse(s)), 'not a valid time'),
);
/** A day in UTC: 2026-11-28. */
const Day = z.string().check(
  z.regex(/^\d{4}-\d\d-\d\d$/, 'expected a day like 2026-11-28'),
  z.refine((s) => !Number.isNaN(Date.parse(s)), 'not a valid day'),
);
// "a with traces of b"; a triple adds "with the malware's files".
const Pair = z.tuple([Count, Count]);
const Triple = z.tuple([Count, Count, Count]);

/** The "figures" part of live.json, field by field as docs/figures.md has it. */
export const FiguresSchema = z.strictObject({
  as_of: Minute,
  devices: Count,
  routers: Count,
  kvm: Count,
  updated: z.strictObject({ routers: Pair, kvm: Pair }),
  open: z.strictObject({ routers: Pair, kvm: Pair }),
  cleaned: z.strictObject({ routers: Count, kvm: Count, still: Count }),
  shell: Count,
  goodcloud: z.strictObject({ on: Pair, off: Pair }),
  pipe: z.strictObject({ since22: Count, since24: Count, last: z.nullable(Day) }),
  newest_command: z.nullable(Minute),
  backdoor: z.strictObject({ devices: Count, mt2500: Count, after_update: Count }),
  kvm_release: z.strictObject({ rm10_release8: Triple, rm10rc_release3: Triple }),
  // The lists go into the charts as text; the limits only keep an odd answer from flooding them.
  series: z.array(z.strictObject({ name: z.string().check(z.regex(/^(4\.6 and older|\d{1,2}\.\d{1,3})$/)), hit: Count, of: Some })).check(z.maxLength(40)),
  sweep: z.array(z.strictObject({ model: z.string().check(z.regex(/^GL-[A-Z0-9-]{2,16}$/)), at: Minute, n: Count, of: Some })).check(z.maxLength(60)),
  hours: z.array(z.strictObject({ hour: z.string().check(z.regex(/^\d{4}-\d\d-\d\dT\d\d$/)), n: Count })).check(z.maxLength(72)),
  hours_routers: Count,
});
export type Figures = z.infer<typeof FiguresSchema>;

/** What the page knows in advance about the figures to come. */
export const ExpectSchema = z.strictObject({ newest_command: z.nullable(Minute) });

/**
 * What an answer is checked against: the fallback's time and number of devices, what is
 * expected, and how many devices a day may come in at most. The build writes it into the
 * page for the browser, so this is checked like the rest.
 */
const GuardSchema = z.strictObject({ as_of: Minute, devices: Count, expect: ExpectSchema, growth_per_day: Some });
export type Guard = z.infer<typeof GuardSchema>;
export function parseGuard(x: unknown): Guard | null {
  const r = z.safeParse(GuardSchema, x);
  return r.success ? r.data : null;
}

export const guardOf = (b: { values: Figures; expect: Guard['expect']; growth_per_day: number }): Guard => ({
  as_of: b.values.as_of,
  devices: b.values.devices,
  expect: b.expect,
  growth_per_day: b.growth_per_day,
});

const MINUTE = 60_000;
const DAY = 86_400_000;

/** The pairs and triples of the answer by their path: [with traces, all, with the malware's files]. */
const pairs = (f: Figures): [string, number[]][] => [
  ['updated.routers', f.updated.routers],
  ['updated.kvm', f.updated.kvm],
  ['open.routers', f.open.routers],
  ['open.kvm', f.open.kvm],
  ['goodcloud.on', f.goodcloud.on],
  ['goodcloud.off', f.goodcloud.off],
  ['kvm_release.rm10_release8', f.kvm_release.rm10_release8],
  ['kvm_release.rm10rc_release3', f.kvm_release.rm10rc_release3],
];

/**
 * The checks of docs/figures.md ("How the page uses it"): the reason the figures cannot be
 * used, or null. `now` is the time of the build, or of the reader's clock.
 */
export function check(f: Figures, g: Guard, now: number): string | null {
  if (f.routers + f.kvm !== f.devices) return `routers (${f.routers}) and KVM devices (${f.kvm}) do not add up to devices (${f.devices})`;
  for (const k of ['routers', 'kvm'] as const) {
    if (f.open[k][1] + f.updated[k][1] !== f[k]) return `open.${k} (${f.open[k][1]}) and updated.${k} (${f.updated[k][1]}) do not add up to ${k} (${f[k]})`;
  }
  const inHours = f.hours.reduce((n, h) => n + h.n, 0);
  if (inHours !== f.hours_routers) return `hours add up to ${inHours}, not to hours_routers (${f.hours_routers})`;
  // "no a larger than its b": the same for the hit and n of a chart against its of
  const all = [...pairs(f), ...f.series.map((s): [string, number[]] => [`series "${s.name}"`, [s.hit, s.of]]), ...f.sweep.map((s): [string, number[]] => [`sweep ${s.model}`, [s.n, s.of]])];
  for (const [name, p] of all) if (p.some((n, j) => j !== 1 && n > p[1])) return `${name} is [${p.join(', ')}], more than all of them`;
  const at = Date.parse(f.as_of), base = Date.parse(g.as_of);
  if (!(at <= now + 5 * MINUTE)) return `as_of ${f.as_of} is in the future`;
  if (!(at >= base)) return `as_of ${f.as_of} is older than the fallback's, ${g.as_of}`;
  if (f.pipe.last && f.pipe.last > f.as_of.slice(0, 10)) return `pipe.last ${f.pipe.last} is later than as_of ${f.as_of}`;
  if (f.newest_command && Date.parse(f.newest_command) > at) return `newest_command ${f.newest_command} is later than as_of ${f.as_of}`;
  // devices never leave the reports; a few may drop out when a device's chosen report is a test
  const floor = Math.ceil(0.9 * g.devices);
  if (f.devices < floor) return `devices ${f.devices} is less than ${floor}, 90 % of the ${g.devices} on ${g.as_of}`;
  const limit = Math.floor(g.devices + g.growth_per_day * Math.max(1, (at - base) / DAY));
  if (f.devices > limit) return `devices ${f.devices} is more than ${limit}: ${g.devices} on ${g.as_of} and at most ${g.growth_per_day} a day since`;
  if (f.newest_command !== g.expect.newest_command) return `newest_command is ${f.newest_command}, expected ${g.expect.newest_command}`;
  return null;
}

/**
 * Whether figures that passed the checks are too old for the build: the report service works
 * them out every 15 minutes at most, so figures more than two days old mean it stopped. The
 * build uses them anyway and the workflow run fails afterwards.
 */
export const stale = (f: Figures, now: number): boolean => now - Date.parse(f.as_of) > 2 * DAY;

/** A figure as the text uses it: a count, a time (2026-11-28T12:56Z) or a day (2026-11-28). */
export type Values = Map<string, number | string>;

/**
 * Every value a placeholder can name, worked out from the figures. A field of the answer by
 * its path (devices, cleaned.still, pipe.last); a pair or triple by its path and .hit, .of,
 * .files, with .pct (with traces per hundred, rounded) and .per100 (the same, rounded to
 * tens, for "of 100 such routers, about 70"); a firmware group as series.4.11 or
 * series.4.6-and-older, the groups 4.7, 4.8 and 4.9 together as series.4.7-4.9. A value that
 * cannot be worked out (a share of nothing, a time that is null, a group that is missing) is
 * left out, so that a text that needs it cannot use these figures.
 */
export function derive(f: Figures): Values {
  const v: Values = new Map();
  const pair = (name: string, hit: number, of: number, files?: number) => {
    v.set(`${name}.hit`, hit);
    v.set(`${name}.of`, of);
    if (files !== undefined) v.set(`${name}.files`, files);
    if (of > 0) {
      v.set(`${name}.pct`, Math.round((100 * hit) / of));
      v.set(`${name}.per100`, Math.round((10 * hit) / of) * 10);
    }
  };
  v.set('as_of', f.as_of);
  for (const k of ['devices', 'routers', 'kvm', 'shell', 'hours_routers'] as const) v.set(k, f[k]);
  for (const [k, n] of Object.entries(f.cleaned)) v.set(`cleaned.${k}`, n);
  for (const [k, n] of Object.entries(f.backdoor)) v.set(`backdoor.${k}`, n);
  v.set('pipe.since22', f.pipe.since22);
  v.set('pipe.since24', f.pipe.since24);
  if (f.pipe.last) v.set('pipe.last', f.pipe.last);
  if (f.newest_command) v.set('newest_command', f.newest_command);
  for (const [name, [a, b, c]] of pairs(f)) pair(name, a, b, c);
  for (const s of f.series) pair(`series.${s.name.replace(/ /g, '-')}`, s.hit, s.of);
  const mid = ['4.7', '4.8', '4.9'].map((n) => f.series.find((s) => s.name === n));
  if (mid.every(Boolean)) pair('series.4.7-4.9', mid.reduce((n, s) => n + s!.hit, 0), mid.reduce((n, s) => n + s!.of, 0));
  return v;
}

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const month = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });

/**
 * A placeholder written out: {devices} as 3,747, {pipe.since24:word} as nine (in words up to
 * nine), {as_of} as Nov 28, 2026, 12:56 UTC, {as_of:short} as Nov 28, 12:56 UTC,
 * {newest_command:time} as November 21, 18:58 UTC, {pipe.last:day} as November 28 (a day has
 * no other format). Throws for a name or a format these values do not have.
 */
export function show(values: Values, ref: string): string {
  const [name, how = ''] = ref.split(':');
  const v = values.get(name);
  if (v === undefined) throw new Error(`unknown placeholder {${ref}}: there is no figure "${name}" (see derive() in src/lib/figures.ts)`);
  if (typeof v === 'number') {
    if (how === '') return fmt(v);
    if (how === 'word') return WORDS[v] ?? fmt(v);
  } else if (v.length === 10) {
    if (how === 'day') return month(v);
  } else {
    if (how === '') return stamp(v);
    if (how === 'short') return `${dayTime(v)} UTC`;
    if (how === 'time') return `${month(v)}, ${v.slice(11, 16)} UTC`;
    if (how === 'day') return month(v);
  }
  const kind = typeof v === 'number' ? 'a count (word)' : v.length === 10 ? 'a day (day)' : 'a time (short, time, day)';
  throw new Error(`unknown placeholder {${ref}}: "${how}" is no format of ${kind}`);
}

// {name} or {name:format}. Braces around anything else, such as code, are left alone.
const REF = /\{([a-z][a-z0-9_.-]*(?::[a-z]+)?)\}/g;

/** A text with its placeholders written out, each as { ref, text }. Backticks are not looked at. */
export function fill(text: string, values: Values): (string | { ref: string; text: string })[] {
  const out: (string | { ref: string; text: string })[] = [];
  let at = 0;
  for (const m of text.matchAll(REF)) {
    out.push(text.slice(at, m.index), { ref: m[1], text: show(values, m[1]) });
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out.filter((p) => p !== '');
}

/**
 * Every placeholder in the strings of a value, with the path of its string (guide.risk.1.text)
 * and whether it stands between backticks, where the page sets code and fills nothing in.
 */
export function placeholders(x: unknown, path = ''): { path: string; ref: string; code: boolean }[] {
  if (typeof x === 'string') return x.split('`').flatMap((part, i) => [...part.matchAll(REF)].map((m) => ({ path, ref: m[1], code: i % 2 === 1 })));
  const at = (k: string) => (path ? `${path}.${k}` : k);
  if (Array.isArray(x)) return x.flatMap((y, i) => placeholders(y, at(String(i))));
  if (x !== null && typeof x === 'object') return Object.entries(x).flatMap(([k, y]) => placeholders(y, at(k)));
  return [];
}

export type Verdict = { ok: true; figures: Figures; values: Values } | { ok: false; refused: boolean; reason: string };

/**
 * Whether the page may use the figures in an answer from live.json (the whole answer, null
 * when there was none), and why not. `used` are the placeholders the page fills in; the
 * figures must give every one of them. Not usable for want of figures ("no answer": no
 * answer at all, no "figures" in it, or "figures": null) is kept apart from refused (an
 * answer that does not match the schema or fails a check): the first is normal while the
 * report service has none, the second means something is wrong.
 */
export function judge(answer: unknown, guard: Guard, used: Iterable<string>, now: number): Verdict {
  const none = (reason: string): Verdict => ({ ok: false, refused: false, reason });
  const refuse = (reason: string): Verdict => ({ ok: false, refused: true, reason });
  if (answer === null || answer === undefined) return none('no answer');
  if (typeof answer !== 'object' || !('figures' in answer)) return none('no "figures" in the answer');
  const x = (answer as { figures: unknown }).figures;
  if (x === null) return none('"figures" is null');
  const r = z.safeParse(FiguresSchema, x);
  if (!r.success) {
    const i = r.error.issues[0];
    return refuse(`${['figures', ...i.path.map(String)].join('.')}: ${i.message}`);
  }
  const why = check(r.data, guard, now);
  if (why) return refuse(why);
  const values = derive(r.data);
  for (const ref of used) {
    try {
      show(values, ref);
    } catch {
      return refuse(`the page needs {${ref}}, which these figures do not give`);
    }
  }
  return { ok: true, figures: r.data, values };
}
