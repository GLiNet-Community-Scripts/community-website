/*
 * Security advisories (content/advisories/*.yaml) and short notices
 * (content/notices.yaml). Loaded and validated at build time like the rest
 * of the content. An advisory drives its own page under /security/, the
 * archive, the RSS feed and, while it is active, the bar on every page,
 * the nav pill, the install sheet notes and the card markers.
 */
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { ExpectSchema, FiguresSchema, check, derive, guardOf, placeholders, show } from './figures';

export const SEVERITY = {
  critical: { label: 'Critical', hint: 'From the internet, no login needed' },
  high: { label: 'High', hint: 'From the local network, or with a login' },
  medium: { label: 'Medium', hint: 'Limited impact or an unusual setup' },
  low: { label: 'Low', hint: 'Hardening, no known attack' },
} as const;

export const STATUS = {
  investigating: { label: 'Under investigation', cls: 'investigating', active: true },
  'fix-rolling-out': { label: 'Fix rolling out', cls: 'rolling', active: true },
  mitigated: { label: 'Workaround only', cls: 'rolling', active: true },
  fixed: { label: 'Fixed', cls: 'fixed', active: false },
  'no-fix': { label: 'No fix', cls: 'nofix', active: false },
} as const;

export const CONFIRMED = {
  'gl-inet-public': {
    label: 'Confirmed by GL.iNet',
    short: 'GL.iNet',
    cls: 'public',
    hint: 'A public statement, release note or forum post by GL.iNet.',
  },
  'gl-inet-staff': {
    label: 'Confirmed by GL.iNet staff',
    short: 'GL.iNet staff',
    cls: 'staff',
    hint: 'Confirmed to the maintainers directly. We only share what GL.iNet agreed to.',
  },
  unconfirmed: {
    label: 'Not confirmed yet',
    short: 'Not confirmed',
    cls: 'unconfirmed',
    hint: 'User or researcher reports that we checked but GL.iNet hasn’t confirmed.',
  },
} as const;

export const SOURCE_TYPE = {
  'gl-inet': { who: 'GL.iNet', what: 'Statement', kind: 'vendor' },
  'gl-inet-forum': { who: 'GL.iNet', what: 'Forum post', kind: 'vendor' },
  'gl-inet-release-notes': { who: 'GL.iNet', what: 'Release notes', kind: 'vendor' },
  'gl-inet-staff': { who: 'GL.iNet staff', what: 'Direct contact', kind: 'vendor' },
  cve: { who: 'CVE record', what: 'CVE program', kind: 'ext' },
  researcher: { who: 'Researcher', what: 'Write-up', kind: 'ext' },
  community: { who: 'Community', what: 'User reports', kind: 'com' },
} as const;

type Keys<T> = [keyof T & string, ...(keyof T & string)[]];
const keys = <T extends object>(o: T) => Object.keys(o) as Keys<T>;

const isGlinet = (url: string) => {
  const host = new URL(url).hostname;
  return host === 'gl-inet.com' || host.endsWith('.gl-inet.com');
};
const CVE_HOSTS = ['nvd.nist.gov', 'www.cve.org', 'cve.org', 'cve.mitre.org'];

const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected a date like 2026-11-20')
  .refine((s) => !Number.isNaN(Date.parse(s)), 'not a valid date');
const Moment = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2}))?$/,
    'expected 2026-11-20, or 2026-11-20T18:05+01:00 (a time needs a zone)',
  )
  .refine((s) => !Number.isNaN(Date.parse(s)), 'not a valid date');
const Https = z.string().url().refine((u) => u.startsWith('https://'), 'links must use https://');
const GlinetLink = z.object({
  label: z.string().min(1),
  url: Https.refine(isGlinet, 'must point to gl-inet.com (docs, downloads, forum)'),
});

const StepSchema = z.object({
  title: z.string().min(1),
  text: z.string().min(1).optional(),
  link: GlinetLink.optional(),
});

const SourceSchema = z
  .object({
    type: z.enum(keys(SOURCE_TYPE)),
    label: z.string().min(1).optional(),
    url: Https.optional(),
    note: z.string().min(1).optional(),
    date: Day,
  })
  .superRefine((s, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (s.type === 'gl-inet-staff') {
      if (s.url) fail('a direct confirmation by GL.iNet staff has no public URL; describe it in "note"');
      if (!s.note) fail('"note" is required for gl-inet-staff');
      return;
    }
    if (!s.label || !s.url) return fail(`"label" and "url" are required for ${s.type}`);
    if (s.type.startsWith('gl-inet') && !isGlinet(s.url)) fail(`a ${s.type} source must link to gl-inet.com`);
    if (s.type === 'cve' && !CVE_HOSTS.includes(new URL(s.url).hostname)) {
      fail(`a cve source must link to ${CVE_HOSTS.join(' or ')}`);
    }
  });

// A guide replaces the plain sections of an advisory page (steps, check, details, unknowns,
// community notes) for an incident that needs more: steps with their reasons, topics with
// their source, open questions with their state, a timeline with a chart. In its texts, a
// path, command, option or address stands between backticks and is set in a monospace face.
const Para = z.string().min(1);
const GuideSchema = z.object({
  // Up to four figures at the top, the first one highlighted.
  glance: z.array(z.object({ label: Para, value: Para, note: Para })).max(4).default([]),
  glance_note: Para.optional(),
  // One line at the top of "Do this now", for every kind of device, set off in a box.
  do_note: z.object({ title: Para, text: Para }).optional(),
  // "Do this now": one list of steps per kind of device. "why" is folded away, "table" is
  // shown (for example firmware versions by model).
  steps: z
    .array(
      z.object({
        audience: Para,
        steps: z
          .array(
            z.object({
              title: Para,
              text: Para,
              command: Para.optional(),
              table: z.object({ caption: Para, rows: z.array(z.object({ k: Para, v: Para })).min(1) }).optional(),
              link: z.object({ label: Para, url: Https }).optional(),
              why: z.array(Para).default([]),
            }),
          )
          .min(1),
      }),
    )
    .min(1),
  steps_note: Para.optional(),
  risk: z.array(z.object({ title: Para, text: Para })).default([]),
  table_help: z.array(Para).default([]),
  // "What we know". A paragraph "@sweep" or "@series" stands for the chart of that name,
  // drawn from the figures.
  topics: z.array(z.object({ title: Para, source: z.enum(['GL.iNet', 'Community', 'Reports', 'Our reading']), lead: Para, body: z.array(Para).min(1) })).default([]),
  // The figures from the anonymous reports (lib/figures.ts): the address of the report
  // service's live.json, whose "figures" the page takes at build and in the browser when
  // they pass the checks, and "values", the figures in the same form, shown otherwise. A
  // text names a figure in braces, {devices} or {open.routers.pct}; the three charts are
  // drawn from them.
  figures: z
    .object({
      live: Https,
      // the figures must say this, or the page keeps its own
      expect: ExpectSchema,
      // devices a day that may come in on top of those in "values", at most
      growth_per_day: z.number().int().min(1),
      values: FiguresSchema,
    })
    .optional(),
  sweep_note: Para.optional(),
  // Under the timeline chart, whose bars are the routers per hour (UTC) by their last command trace.
  hours_note: Para.optional(),
  backdoor: z
    .object({ lead: Para, rows: z.array(z.object({ label: Para, text: Para })).min(1), command: Para.optional(), command_note: Para.optional(), note: Para.optional() })
    .optional(),
  questions: z
    .array(z.object({ group: Para, items: z.array(z.object({ q: Para, status: z.enum(['open', 'likely', 'disputed', 'no']), a: Para })).min(1) }))
    .default([]),
  checks: z.array(z.object({ title: Para, command: Para, good: Para, bad: Para, note: Para.optional() })).default([]),
  checks_note: Para.optional(),
  thanks: z.object({ names: z.array(Para).min(1), note: Para.optional() }).optional(),
  ai_note: Para.optional(),
});

// The texts of a guide in which components/AdvisoryGuide.astro fills in the figures. A
// placeholder anywhere else would show as it stands.
const FILLED = /^guide\.(glance\.\d+\.(value|note)|glance_note|do_note\.(title|text)|steps\.\d+\.steps\.\d+\.(title|text|why\.\d+|table\.caption)|steps_note|risk\.\d+\.(title|text)|table_help\.\d+|topics\.\d+\.(title|lead|body\.\d+)|sweep_note|hours_note|backdoor\.(lead|rows\.\d+\.text|command_note|note)|questions\.\d+\.items\.\d+\.(q|a)|checks\.\d+\.(title|good|bad|note)|checks_note)$/;

const AdvisorySchema = z.object({
  id: z.string().regex(/^CSA-\d{4}-\d{2,}$/, 'expected an ID like CSA-2026-01'),
  title: z.string().min(1).max(120),
  severity: z.enum(keys(SEVERITY)),
  vendor_severity: z.string().min(1).optional(),
  exploited: z.boolean().default(false),
  status: z.enum(keys(STATUS)),
  published: Day,
  updated: Moment,
  banner: z.string().min(1).max(170).optional(),
  // Active advisories only: the bar disappears after this date (end of day, UTC)
  // or moment. Fixed ones show a green "Resolved" bar for RESOLVED_HOURS by themselves.
  banner_until: Moment.optional(),
  cve: z.union([z.literal('requested'), z.array(z.string().regex(/^CVE-\d{4}-\d{4,}$/))]).default([]),
  confirmed: z.enum(keys(CONFIRMED)),
  summary: z.string().min(1),
  affected: z.object({
    summary: z.string().min(1),
    products: z.array(z.string().min(1)).default([]),
    firmware: z.string().min(1).optional(),
    fixed_in: z.string().min(1).optional(),
    not_affected: z.string().min(1).optional(),
    // Optional: models and firmware versions on which traces were reported.
    // Not a list of affected devices: say so in "note". Needs a time and a source.
    reported: z
      .object({
        as_of: Moment,
        source: z.object({ label: z.string().min(1), url: Https }),
        note: z.string().min(1).optional(),
        // Optional: a list worked out from the reports, added to the models below at
        // build time and in the browser. The address of the worker's live.json; the list
        // is its "reported" part, the shape: see parseLive in lib/reported.ts.
        live: Https.optional(),
        models: z.array(z.object({ name: z.string().min(1), sku: z.string().min(1).optional(), kind: z.string().min(1).optional(), firmware: z.array(z.string().min(1)).default([]) })).min(1),
      })
      .optional(),
  }),
  models: z
    .array(
      z.object({
        name: z.string().min(1),
        sku: z.string().min(1).optional(),
        affected: z.string().min(1),
        fixed: z.string().min(1).optional(),
        released: Day.optional(),
        expected: z.string().min(1).optional(),
        eol: z.boolean().default(false),
        note: z.string().min(1).optional(),
      }),
    )
    .default([]),
  actions: z
    .array(z.object({ audience: z.string().min(1).optional(), steps: z.array(StepSchema).min(1) }))
    .min(1),
  check: z
    .array(
      z.object({
        title: z.string().min(1),
        text: z.string().min(1).optional(),
        menu: z.array(z.string().min(1)).optional(),
        command: z.string().min(1).optional(),
      }),
    )
    .default([]),
  details: z.string().min(1).optional(),
  unknowns: z.array(z.string().min(1)).default([]),
  // "more": a second line under the entry, shown smaller. In a guide, "tag" also picks the
  // row of the chart: Attack, Vendor or Community.
  timeline: z.array(z.object({ at: Moment, text: z.string().min(1), more: z.string().min(1).optional(), tag: z.string().min(1).optional() })).min(1),
  sources: z.array(SourceSchema).min(1),
  contacts: z
    .array(
      z.object({
        label: z.string().min(1),
        email: z.string().email().refine((e) => e.endsWith('@gl-inet.com'), 'only @gl-inet.com addresses'),
      }),
    )
    .default([]),
  apps: z.array(z.string().min(1)).default([]),
  apps_note: z.string().min(1).optional(),
  // A fix or check tool built by the community, shown as its own card right
  // after "Do this now" and as a link in the bar. Not GL.iNet's.
  community_fix: z
    .object({
      title: z.string().min(1).max(90),
      text: z.string().min(1),
      // What it is not: shown in the card under the text.
      caveat: z.string().min(1),
      // Optional one-liner at the top of "Do this now", before GL.iNet's steps,
      // when the tool should be run before them (a reset wipes what it looks for).
      before: z.string().min(1).max(160).optional(),
      // Optional: put the tool first in "Do this now", ahead of GL.iNet's steps,
      // with this command and up to five short points on what it does. The
      // dark green card further down is then left out.
      command: z.string().min(1).optional(),
      // Optional: the same command with other tools (curl, wget). The reader can
      // switch between them; the first one is shown.
      command_variants: z.array(z.object({ name: z.string().min(1).max(12), command: z.string().min(1) })).max(4).default([]),
      // Optional: the worker's live.json. The page reads the version of the script served
      // now and its release time from there ("script": see lib/script-version.ts) and shows
      // them with the tool, next to `rerun`.
      version_url: z.string().url().optional(),
      // Optional: why to run the tool again, one or two sentences, shown with the version.
      // a command in it goes between backticks
      rerun: z.string().min(1).max(260).optional(),
      // Optional: who wrote it, one or two sentences, shown with the tool.
      author: z.string().min(1).max(260).optional(),
      does: z.array(z.string().min(1).max(120)).max(5).default([]),
      link: z.object({ label: z.string().min(1), url: z.union([z.string().regex(/^\/[a-z0-9/-]*$/), Https]) }),
      image: z.string().regex(/^\/[a-z0-9/._-]+$/).optional(),
    })
    .optional(),
  guide: GuideSchema.optional(),
  // Our own view as the community team, kept apart from what GL.iNet says.
  community: z
    .object({
      date: Day,
      notes: z
        .array(
          z.object({
            // Optional anchor of the note on the page (#goodcloud), for links to it.
            // Must not repeat another note's id or a section id of the page.
            id: z.string().regex(/^[a-z0-9-]+$/).optional(),
            title: z.string().min(1).max(90),
            text: z.string().min(1),
            // Optional one-liner shown at the top of "Do this now", before the steps,
            // when people should read this note before they act. All of them share one
            // box, each linked to its note.
            before: z.string().min(1).max(160).optional(),
            // Optional link to community work (a script, a write-up): a page of
            // this site ("/security/csa-2026-01/fix/") or an https:// address.
            // Unlike the links in "actions" it may point outside gl-inet.com.
            link: z
              .object({ label: z.string().min(1), url: z.union([z.string().regex(/^\/[a-z0-9/-]*$/), Https]) })
              .optional(),
          }),
        )
        .min(1),
    })
    .optional(),
});

const NoticeSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  level: z.enum(['info', 'warning']).default('info'),
  text: z.string().min(1).max(170),
  link: z.object({ label: z.string().min(1), url: Https }).optional(),
  from: Moment.optional(),
  until: Moment,
  dismissible: z.boolean().default(true),
});

type AdvisoryInput = z.infer<typeof AdvisorySchema>;
export type Notice = z.infer<typeof NoticeSchema>;
export type BannerLevel = 'critical' | 'warning' | 'resolved';

export interface Advisory extends AdvisoryInput {
  slug: string;
  url: string;
  active: boolean;
  /** Colour of the advisory: critical/warning while active (by severity), resolved after. */
  tone: BannerLevel;
  /** The same while the bar is shown, null when it isn't (expired or never). */
  level: BannerLevel | null;
  /** When the bar disappears (ISO), null when it stays as long as the advisory is active. */
  bannerEnds: string | null;
  /** Archive filter bucket. */
  bucket: 'active' | 'fixed' | 'nofix';
  statusLabel: string;
  fixedIn: string | null;
  rollout: { released: number; total: number } | null;
  year: string;
}

const RANK = { critical: 0, high: 1, medium: 2, low: 3 };

/** How long a fixed advisory keeps its green "Resolved" bar after "updated". */
export const RESOLVED_HOURS = 48;

/** End of a day (UTC) for date-only values, the instant itself otherwise. */
const until = (s: string) => Date.parse(s) + (s.includes('T') ? 0 : 86_400_000 - 1);

function parse<T>(schema: z.ZodType<T>, data: unknown, file: string): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`Invalid content in ${file}:\n${issues}`);
  }
  return result.data;
}

function readAdvisories(appIds: Set<string>, now: number): Advisory[] {
  const dir = path.join(process.cwd(), 'content', 'advisories');
  if (!fs.existsSync(dir)) return [];
  const seen = new Set<string>();
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.yaml') && !f.startsWith('_'))
    .map((f) => {
      const file = `content/advisories/${f}`;
      const a = parse(AdvisorySchema, YAML.parse(fs.readFileSync(path.join(dir, f), 'utf8')), file);
      const die = (msg: string) => {
        throw new Error(`${file}: ${msg}`);
      };
      const slug = a.id.toLowerCase();
      if (f !== `${slug}.yaml`) die(`the file name must be ${slug}.yaml to match the id ${a.id}`);
      if (seen.has(a.id)) die(`duplicate id ${a.id}`);
      seen.add(a.id);

      const status = STATUS[a.status];
      if (status.active && !a.banner) die('an active advisory needs "banner", the one-line text for the top bar');
      if (!status.active && a.banner_until) {
        die(`"banner_until" is for active advisories; a fixed one shows its "Resolved" bar for ${RESOLVED_HOURS} hours after "updated" by itself`);
      }
      if (a.confirmed !== 'unconfirmed') {
        const wanted = a.confirmed === 'gl-inet-staff' ? ['gl-inet-staff'] : ['gl-inet', 'gl-inet-forum', 'gl-inet-release-notes'];
        if (!a.sources.some((s) => wanted.includes(s.type))) {
          die(`confirmed: ${a.confirmed} needs a source of type ${wanted.join(' or ')}`);
        }
      }
      for (const id of a.apps) if (!appIds.has(id)) die(`apps: unknown app "${id}" (use the id from the app's page anchor)`);
      const noteIds = (a.community?.notes ?? []).flatMap((n) => (n.id ? [n.id] : []));
      const sectionIds = ['top', 'do', 'community-fix', 'community', 'models', 'risk', 'check', 'details', 'backdoor', 'unknowns', 'timeline', 'sources', 'thanks', 'apps'];
      for (const id of noteIds) {
        if (noteIds.indexOf(id) !== noteIds.lastIndexOf(id)) die(`community.notes: duplicate id "${id}"`);
        if (sectionIds.includes(id)) die(`community.notes: id "${id}" is already a section of the page`);
      }
      // The figures: the fallback must pass the checks by itself, and every placeholder must
      // name one of its values, in a text that is filled in, outside backticks.
      const fig = a.guide?.figures;
      const why = fig && check(fig.values, guardOf(fig), now);
      if (why) die(`guide.figures.values: ${why}`);
      const values = fig ? derive(fig.values) : null;
      for (const p of placeholders(a)) {
        const at = `${p.path}: {${p.ref}}`;
        if (p.code) die(`${at} stands between backticks, where nothing is filled in`);
        if (!FILLED.test(p.path)) die(`${at}: figures are not filled in here, only in the running texts of the guide (the timeline keeps its numbers)`);
        if (!values) die(`${at} needs guide.figures`);
        try {
          show(values!, p.ref);
        } catch (e) {
          die(`${p.path}: ${(e as Error).message}`);
        }
      }

      // Colour of the advisory everywhere; the bar uses it while it is shown.
      const tone: BannerLevel = status.active ? (RANK[a.severity] <= RANK.high ? 'critical' : 'warning') : 'resolved';
      const ends = status.active
        ? (a.banner_until ? until(a.banner_until) : null)
        : a.status === 'fixed' ? Date.parse(a.updated) + RESOLVED_HOURS * 3_600_000 : null;
      const shown = status.active ? ends === null || now <= ends : Boolean(a.banner) && ends !== null && now <= ends;
      const fixable = a.models.filter((m) => !m.eol && m.fixed);
      const fixes = [...new Set(fixable.map((m) => m.fixed!))];
      const fixedIn = a.affected.fixed_in ?? (fixes.length === 1 ? fixes[0] : null);
      const label = a.status === 'fixed' && fixedIn && /^\d/.test(fixedIn) ? `Fixed in ${fixedIn}` : status.label;

      return {
        ...a,
        timeline: [...a.timeline].sort((x, y) => Date.parse(y.at) - Date.parse(x.at)),
        slug,
        url: `/security/${slug}/`,
        active: status.active,
        tone,
        level: shown ? tone : null,
        bannerEnds: ends === null ? null : new Date(ends).toISOString(),
        bucket: status.active ? 'active' : a.status === 'no-fix' ? 'nofix' : 'fixed',
        statusLabel: label,
        fixedIn,
        rollout: fixable.length ? { released: fixable.filter((m) => m.released).length, total: fixable.length } : null,
        year: a.published.slice(0, 4),
      } satisfies Advisory;
    })
    .sort((x, y) => y.published.localeCompare(x.published) || y.id.localeCompare(x.id));
}

function readNotices(): Notice[] {
  const file = path.join(process.cwd(), 'content', 'notices.yaml');
  if (!fs.existsSync(file)) return [];
  return parse(z.array(NoticeSchema).nullable(), YAML.parse(fs.readFileSync(file, 'utf8')), 'content/notices.yaml') ?? [];
}

export function loadSecurity(appIds: Set<string>, now = Date.now()) {
  const advisories = readAdvisories(appIds, now);
  const active = advisories
    .filter((a) => a.active)
    .sort((x, y) => RANK[x.severity] - RANK[y.severity] || Date.parse(y.updated) - Date.parse(x.updated));
  // Active advisories whose bar is shown (banner_until not passed)
  const urgent = active.filter((a) => a.level);
  // The advisory in the bar: the most severe shown one, else a recently fixed one.
  const lead = urgent[0] ?? advisories.find((a) => a.level === 'resolved') ?? null;
  const byApp = new Map<string, Advisory>();
  for (const a of [...urgent].reverse()) for (const id of a.apps) byApp.set(id, a);

  const all = readNotices();
  const notices = all.filter((n) => (!n.from || now >= Date.parse(n.from)) && now <= until(n.until));
  // The next moment a bar appears or disappears on its own. The 30-minute job
  // (.github/workflows/notices-watch.yml) deploys once it has passed.
  const moments = [
    ...advisories.filter((a) => a.level && a.bannerEnds).map((a) => Date.parse(a.bannerEnds!)),
    ...all.flatMap((n) => [n.from ? Date.parse(n.from) : NaN, until(n.until)]),
  ].filter((t) => t > now);
  const nextChange = moments.length ? new Date(Math.min(...moments)).toISOString() : null;
  return { advisories, active, urgent, lead, byApp, notices, nextChange };
}

export type Security = ReturnType<typeof loadSecurity>;

/*
 * Everything that is currently shown as a bar or panel, for other sites and
 * scripts (firmware.gl-i.net, its terminal menu): /notices.json and
 * /notices.tsv. Active advisories first (most severe first), then recently
 * fixed ones, then short notices.
 */
export interface Feed {
  kind: 'advisory' | 'notice';
  id: string;
  level: BannerLevel | Notice['level'];
  text: string;
  url: string;
  updated: string;
  title?: string;
  severity?: Advisory['severity'];
  status?: string;
  exploited?: boolean;
  until?: string;
}

export function feedItems(security: Security, siteUrl: string): Feed[] {
  const abs = (u: string) => new URL(u, siteUrl).href;
  const shown = [...security.urgent, ...security.advisories.filter((a) => a.level === 'resolved')];
  return [
    ...shown.map((a) => ({
      kind: 'advisory' as const,
      id: a.id,
      level: a.level!,
      text: a.banner!,
      url: abs(a.url),
      updated: a.updated,
      title: a.title,
      severity: a.severity,
      status: a.statusLabel,
      exploited: a.exploited,
      ...(a.bannerEnds ? { until: a.bannerEnds } : {}),
    })),
    ...security.notices.map((n) => ({
      kind: 'notice' as const,
      id: n.id,
      level: n.level,
      text: n.text,
      url: n.link?.url ?? abs('/security/'),
      updated: n.from ?? n.until,
      until: n.until,
    })),
  ];
}
