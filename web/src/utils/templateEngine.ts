/**
 * Safe template engine in the Jinja syntax Frappe print formats use. Nothing is evaluated as code:
 * expressions are paths, literals, comparisons and filters only.
 *
 *   {{ employee.name }}  {{ salary.basic | currency }}  {{ joining_date | date("DD MMM YYYY") }}
 *   {{ amount | words }}  {{ name | upper }}  {{ manager | default("HR") }}  {{ logo_html | safe }}
 *   {% if employment_type == "Intern" %} … {% elif pf_applicable %} … {% else %} … {% endif %}
 *   {% for row in salary_breakup %} {{ loop.index }}. {{ row.component }}: {{ row.monthly | currency }} {% endfor %}
 *
 * Output is HTML-escaped unless the `safe` filter is used. Unknown names render as empty text,
 * so a template never fails on missing data.
 */
// NOTE: this file is shared verbatim with web/src/utils/templateEngine.ts (browser previews).
// Keep it free of imports; a backend test fails if the two copies differ.

/** Indian numbering, e.g. 125000 -> "One Lakh Twenty Five Thousand Rupees Only" */
export function amountInWords(amount: number): string {
  const n = Math.round(Math.abs(amount));
  if (n === 0) return 'Zero Rupees Only';
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (x: number) => (x < 20 ? ones[x] : `${tens[Math.floor(x / 10)]}${x % 10 ? ' ' + ones[x % 10] : ''}`);
  const three = (x: number) => (x >= 100 ? `${ones[Math.floor(x / 100)]} Hundred${x % 100 ? ' ' + two(x % 100) : ''}` : two(x));
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(`${three(crore)} Crore`);
  if (lakh) parts.push(`${two(lakh)} Lakh`);
  if (thousand) parts.push(`${two(thousand)} Thousand`);
  if (rest) parts.push(three(rest));
  return `${parts.join(' ')} Rupees Only`;
}

type Data = Record<string, any>;

export class TemplateError extends Error {}

/* ---------------- Filters ---------------- */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function toDate(v: any): Date | null {
  if (v instanceof Date) return v;
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** DD, D, MM, MMM, MMMM, YYYY, YY tokens. Default "DD MMM YYYY" (e.g. 07 Dec 2026). */
export function formatDate(v: any, fmt = 'DD MMM YYYY'): string {
  const d = toDate(v);
  if (!d) return v == null ? '' : String(v);
  const day = d.getUTCDate();
  const mon = d.getUTCMonth();
  const year = d.getUTCFullYear();
  return fmt.replace(/YYYY|YY|MMMM|MMM|MM|DD|D/g, (t) => {
    switch (t) {
      case 'YYYY': return String(year);
      case 'YY': return String(year).slice(-2);
      case 'MMMM': return MONTHS[mon];
      case 'MMM': return MONTHS[mon].slice(0, 3);
      case 'MM': return String(mon + 1).padStart(2, '0');
      case 'DD': return String(day).padStart(2, '0');
      default: return String(day);
    }
  });
}

const num = (v: any): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = parseFloat(String(v ?? '').replace(/[₹,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};

export const FILTERS: Record<string, (v: any, ...args: any[]) => any> = {
  upper: (v) => String(v ?? '').toUpperCase(),
  lower: (v) => String(v ?? '').toLowerCase(),
  title: (v) => String(v ?? '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()),
  capitalize: (v) => { const s = String(v ?? ''); return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(); },
  trim: (v) => String(v ?? '').trim(),
  default: (v, d = '') => (v === undefined || v === null || v === '' ? d : v),
  date: (v, fmt) => formatDate(v, fmt),
  currency: (v, decimals = 0) => {
    const n = num(v);
    return n === null ? '' : '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  },
  number: (v, decimals = 0) => {
    const n = num(v);
    return n === null ? '' : n.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  },
  round: (v, decimals = 0) => {
    const n = num(v);
    return n === null ? '' : Math.round(n * 10 ** decimals) / 10 ** decimals;
  },
  words: (v) => {
    const n = num(v);
    return n === null ? '' : amountInWords(n);
  },
  length: (v) => (Array.isArray(v) || typeof v === 'string' ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0),
  join: (v, sep = ', ') => (Array.isArray(v) ? v.join(sep) : String(v ?? '')),
  first: (v) => (Array.isArray(v) ? v[0] : v),
  last: (v) => (Array.isArray(v) ? v[v.length - 1] : v),
  sum: (v, attr?: string) => (Array.isArray(v) ? v.reduce((a, x) => a + (num(attr ? x?.[attr] : x) || 0), 0) : 0),
  nl2br: (v) => new SafeString(escapeHtml(String(v ?? '')).replace(/\n/g, '<br>')),
  safe: (v) => new SafeString(v == null ? '' : String(v)),
};

/* ---------------- Escaping ---------------- */

export class SafeString {
  constructor(public value: string) {}
  toString() {
    return this.value;
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function output(v: any, autoescape: boolean): string {
  if (v instanceof SafeString) return v.value;
  if (v === undefined || v === null || v === false) return '';
  if (Array.isArray(v)) return output(v.join(', '), autoescape);
  if (typeof v === 'object' || typeof v === 'function') return '';
  const s = String(v);
  return autoescape ? escapeHtml(s) : s;
}

/* ---------------- Expressions ---------------- */

type Tok = { t: 'num' | 'str' | 'name' | 'op' | 'punct'; v: string };

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) { s += src[j + 1]; j += 2; continue; }
        s += src[j++];
      }
      if (j >= src.length) throw new TemplateError(`Unclosed string in "${src}"`);
      out.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '>=', '<='].includes(two)) { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('<>'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    if ('|(),.[]'.includes(c)) { out.push({ t: 'punct', v: c }); i++; continue; }
    const n = src.slice(i).match(/^-?\d+(\.\d+)?/);
    if (n && (c !== '-' || out.length === 0 || out[out.length - 1].t === 'op' || out[out.length - 1].v === '(' || out[out.length - 1].v === ',')) {
      out.push({ t: 'num', v: n[0] }); i += n[0].length; continue;
    }
    const w = src.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (w) { out.push({ t: 'name', v: w[0] }); i += w[0].length; continue; }
    throw new TemplateError(`Unexpected "${c}" in "${src}"`);
  }
  return out;
}

class Expr {
  private i = 0;
  constructor(private toks: Tok[], private src: string) {}

  static evaluate(src: string, scope: Data): any {
    const p = new Expr(lex(src), src);
    const v = p.or(scope);
    if (p.i < p.toks.length) throw new TemplateError(`Unexpected "${p.toks[p.i].v}" in "${src}"`);
    return v;
  }

  private peek() { return this.toks[this.i]; }
  private take(v?: string) {
    const t = this.toks[this.i];
    if (!t || (v !== undefined && t.v !== v)) throw new TemplateError(`Expected "${v ?? 'value'}" in "${this.src}"`);
    this.i++;
    return t;
  }
  private isWord(w: string) { const t = this.peek(); return t && t.t === 'name' && t.v === w; }

  private or(s: Data): any {
    let l = this.and(s);
    while (this.isWord('or')) { this.i++; const r = this.and(s); l = truthy(l) || truthy(r); }
    return l;
  }
  private and(s: Data): any {
    let l = this.not(s);
    while (this.isWord('and')) { this.i++; const r = this.not(s); l = truthy(l) && truthy(r); }
    return l;
  }
  private not(s: Data): any {
    if (this.isWord('not')) { this.i++; return !truthy(this.not(s)); }
    return this.cmp(s);
  }
  private cmp(s: Data): any {
    const l = this.filtered(s);
    const t = this.peek();
    if (t && t.t === 'op') {
      this.i++;
      const r = this.filtered(s);
      const [a, b] = numericPair(l, r);
      switch (t.v) {
        case '==': return a == b; // eslint-disable-line eqeqeq
        case '!=': return a != b; // eslint-disable-line eqeqeq
        case '>': return a > b;
        case '<': return a < b;
        case '>=': return a >= b;
        case '<=': return a <= b;
      }
    }
    if (this.isWord('in')) {
      this.i++;
      const r = this.filtered(s);
      if (Array.isArray(r)) return r.includes(l);
      return String(r ?? '').includes(String(l ?? ''));
    }
    return l;
  }
  private filtered(s: Data): any {
    let v = this.primary(s);
    while (this.peek()?.v === '|') {
      this.i++;
      const name = this.take().v;
      const fn = FILTERS[name];
      if (!fn) throw new TemplateError(`Unknown filter "${name}"`);
      const args: any[] = [];
      if (this.peek()?.v === '(') {
        this.i++;
        while (this.peek() && this.peek().v !== ')') {
          args.push(this.filtered(s));
          if (this.peek()?.v === ',') this.i++;
        }
        this.take(')');
      }
      v = fn(v, ...args);
    }
    return v;
  }
  private primary(s: Data): any {
    const t = this.take();
    if (t.t === 'num') return Number(t.v);
    if (t.t === 'str') return t.v;
    if (t.v === '(') { const v = this.or(s); this.take(')'); return v; }
    if (t.t !== 'name') throw new TemplateError(`Unexpected "${t.v}" in "${this.src}"`);
    if (t.v === 'true' || t.v === 'True') return true;
    if (t.v === 'false' || t.v === 'False') return false;
    if (t.v === 'none' || t.v === 'None' || t.v === 'null') return null;
    let v: any = own(s, t.v);
    while (this.peek() && (this.peek().v === '.' || this.peek().v === '[')) {
      if (this.take().v === '.') {
        v = own(v, this.take().v);
      } else {
        const key = this.or(s);
        this.take(']');
        v = own(v, key);
      }
    }
    return v;
  }
}

/** Only the data's own properties are visible: no prototype members (constructor, __proto__…), no functions. */
function own(obj: any, key: any): any {
  if (obj == null || (typeof obj !== 'object' && typeof obj !== 'string')) return undefined;
  const k = String(key);
  if (!Object.prototype.hasOwnProperty.call(obj, k)) return undefined;
  const v = obj[k];
  return typeof v === 'function' ? undefined : v;
}

function numericPair(a: any, b: any): [any, any] {
  const na = typeof a === 'number' || (typeof a === 'string' && a.trim() !== '' && !Number.isNaN(Number(a)));
  const nb = typeof b === 'number' || (typeof b === 'string' && b.trim() !== '' && !Number.isNaN(Number(b)));
  return na && nb ? [Number(a), Number(b)] : [a ?? '', b ?? ''];
}

export function truthy(v: any): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof SafeString) return v.value !== '';
  return !!v && v !== '0';
}

/* ---------------- Template parsing ---------------- */

type Node =
  | { k: 'text'; v: string }
  | { k: 'out'; expr: string }
  | { k: 'if'; branches: { cond: string | null; body: Node[] }[] }
  | { k: 'for'; item: string; list: string; body: Node[]; empty: Node[] };

const TAG = /\{\{([\s\S]*?)\}\}|\{%-?\s*([\s\S]*?)\s*-?%\}|\{#[\s\S]*?#\}/g;

function parse(src: string): Node[] {
  const root: Node[] = [];
  const stack: { node: Node | null; body: Node[] }[] = [{ node: null, body: root }];
  let last = 0;
  const top = () => stack[stack.length - 1];
  for (const m of src.matchAll(TAG)) {
    if (m.index! > last) top().body.push({ k: 'text', v: src.slice(last, m.index) });
    last = m.index! + m[0].length;
    if (m[1] !== undefined) {
      top().body.push({ k: 'out', expr: m[1].trim() });
      continue;
    }
    if (m[2] === undefined) continue; // comment
    const stmt = m[2].trim();
    const [kw] = stmt.split(/\s+/, 1);
    const rest = stmt.slice(kw.length).trim();
    if (kw === 'if') {
      const node: Node = { k: 'if', branches: [{ cond: rest, body: [] }] };
      top().body.push(node);
      stack.push({ node, body: (node as any).branches[0].body });
    } else if (kw === 'elif' || kw === 'else') {
      const cur = top().node as any;
      if (cur?.k === 'if') {
        const b = { cond: kw === 'elif' ? rest : null, body: [] as Node[] };
        cur.branches.push(b);
        top().body = b.body;
      } else if (cur?.k === 'for' && kw === 'else') {
        top().body = cur.empty;
      } else throw new TemplateError(`"{% ${kw} %}" without an open "{% if %}"`);
    } else if (kw === 'endif' || kw === 'endfor') {
      const want = kw === 'endif' ? 'if' : 'for';
      if ((top().node as any)?.k !== want) throw new TemplateError(`"{% ${kw} %}" without a matching "{% ${want} %}"`);
      stack.pop();
    } else if (kw === 'for') {
      const fm = rest.match(/^([A-Za-z_]\w*)\s+in\s+(.+)$/);
      if (!fm) throw new TemplateError(`Write loops as "{% for row in list %}", not "{% ${stmt} %}"`);
      const node: Node = { k: 'for', item: fm[1], list: fm[2], body: [], empty: [] };
      top().body.push(node);
      stack.push({ node, body: (node as any).body });
    } else {
      throw new TemplateError(`Unknown tag "{% ${kw} %}". Supported: if, elif, else, endif, for, endfor.`);
    }
  }
  if (last < src.length) top().body.push({ k: 'text', v: src.slice(last) });
  if (stack.length > 1) throw new TemplateError(`Missing "{% end${(top().node as any).k} %}"`);
  return root;
}

function run(nodes: Node[], scope: Data, autoescape: boolean, depth = 0): string {
  if (depth > 20) throw new TemplateError('Template nests too deeply.');
  let out = '';
  for (const n of nodes) {
    if (n.k === 'text') out += n.v;
    else if (n.k === 'out') out += output(Expr.evaluate(n.expr, scope), autoescape);
    else if (n.k === 'if') {
      const b = n.branches.find((x) => x.cond === null || truthy(Expr.evaluate(x.cond, scope)));
      if (b) out += run(b.body, scope, autoescape, depth + 1);
    } else {
      const list = Expr.evaluate(n.list, scope);
      const items: any[] = Array.isArray(list) ? list : list && typeof list === 'object' ? Object.values(list) : [];
      if (!items.length) { out += run(n.empty, scope, autoescape, depth + 1); continue; }
      items.slice(0, 1000).forEach((item, i) => {
        const loop = { index: i + 1, index0: i, first: i === 0, last: i === items.length - 1, length: items.length };
        out += run(n.body, { ...scope, [n.item]: item, loop }, autoescape, depth + 1);
      });
    }
  }
  return out;
}

/** Render a template. Throws TemplateError for syntax mistakes (with a readable message). */
export function renderTemplate(src: string, data: Data, opts: { autoescape?: boolean } = {}): string {
  if (!src) return '';
  if (src.length > 500_000) throw new TemplateError('Template is too large.');
  return run(parse(src), data, opts.autoescape !== false);
}

/** Check a template for syntax errors without data. Returns null when it is fine. */
export function validateTemplate(src: string): string | null {
  try {
    parse(src);
    // Parse every expression against empty data: catches bad syntax and unknown filters before saving
    for (const m of src.matchAll(/\{\{([\s\S]*?)\}\}|\{%-?\s*(?:if|elif)\s+([\s\S]*?)\s*-?%\}|\{%-?\s*for\s+\w+\s+in\s+([\s\S]*?)\s*-?%\}/g)) {
      Expr.evaluate((m[1] ?? m[2] ?? m[3]).trim(), {});
    }
    return null;
  } catch (err: any) {
    return err.message;
  }
}
