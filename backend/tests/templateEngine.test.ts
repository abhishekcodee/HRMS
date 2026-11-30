import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { formatDate, renderTemplate, validateTemplate } from '../src/modules/documentManagement/templateEngine.js';
import { resolveTemplateVariables } from '../src/modules/documentManagement/variableResolver.js';

const r = (t: string, d: Record<string, any> = {}) => renderTemplate(t, d);

describe('template engine: output and filters', () => {
  it('prints paths and legacy names, empty for unknown', () => {
    expect(r('Dear {{ employee.name }}, {{employee_code}}!{{ missing }}', { employee: { name: 'Asha' }, employee_code: 'E7' })).toBe('Dear Asha, E7!');
  });

  it('escapes HTML unless marked safe', () => {
    expect(r('{{ x }}', { x: '<b>A & B</b>' })).toBe('&lt;b&gt;A &amp; B&lt;/b&gt;');
    expect(r('{{ x | safe }}', { x: '<b>ok</b>' })).toBe('<b>ok</b>');
    expect(renderTemplate('{{ x }}', { x: 'A & B' }, { autoescape: false })).toBe('A & B');
  });

  it('formats money, words, dates and text', () => {
    expect(r('{{ v | currency }}', { v: 125000 })).toBe('₹1,25,000');
    expect(r('{{ v | currency(2) }}', { v: '1234.5' })).toBe('₹1,234.50');
    expect(r('{{ v | words }}', { v: 125000 })).toBe('One Lakh Twenty Five Thousand Rupees Only');
    expect(r('{{ d | date }}', { d: '2026-12-07' })).toBe('07 Dec 2026');
    expect(r('{{ d | date("D MMMM, YYYY") }}', { d: '2026-12-07' })).toBe('7 December, 2026');
    expect(r('{{ n | upper }} {{ n | title }}', { n: 'asha rao' })).toBe('ASHA RAO Asha Rao');
    expect(r('{{ m | default("HR Team") }}', { m: '' })).toBe('HR Team');
    expect(r('{{ rows | sum("amt") | currency }}', { rows: [{ amt: 100 }, { amt: '250' }] })).toBe('₹350');
    expect(formatDate('not a date')).toBe('not a date');
  });
});

describe('template engine: logic', () => {
  const tpl = '{% if type == "Intern" %}stipend{% elif pf and ctc >= 300000 %}PF+high{% elif pf %}PF{% else %}none{% endif %}';

  it('branches with comparisons, and/or/not', () => {
    expect(r(tpl, { type: 'Intern' })).toBe('stipend');
    expect(r(tpl, { type: 'FT', pf: true, ctc: '450000' })).toBe('PF+high');
    expect(r(tpl, { type: 'FT', pf: true, ctc: 200000 })).toBe('PF');
    expect(r(tpl, { type: 'FT', pf: false })).toBe('none');
    expect(r('{% if not x %}empty{% endif %}', { x: [] })).toBe('empty');
    expect(r('{% if "Pune" in city %}yes{% endif %}', { city: 'Pune, MH' })).toBe('yes');
  });

  it('loops with loop variables and an empty branch', () => {
    const rows = [{ c: 'Basic', m: 20000 }, { c: 'HRA', m: 8000 }];
    expect(r('{% for row in rows %}{{ loop.index }}.{{ row.c }}={{ row.m | currency }}{% if not loop.last %}; {% endif %}{% endfor %}', { rows }))
      .toBe('1.Basic=₹20,000; 2.HRA=₹8,000');
    expect(r('{% for t in terms %}x{% else %}No terms{% endfor %}', { terms: [] })).toBe('No terms');
  });

  it('ignores comments and leaves CSS braces alone', () => {
    expect(r('{# note #}<style>p { color: red }</style>{{ a }}', { a: 1 })).toBe('<style>p { color: red }</style>1');
  });

  it('reports syntax errors clearly and never runs code', () => {
    expect(validateTemplate('{% if a %}x')).toMatch(/endif/);
    expect(validateTemplate('{% endfor %}')).toMatch(/without a matching/);
    expect(validateTemplate('{{ a | explode }}')).toMatch(/Unknown filter/);
    expect(validateTemplate('{% for r in rows | bogus %}{% endfor %}')).toMatch(/Unknown filter/);
    expect(validateTemplate('{{ a | currency }} {% if b > 1 %}{% endif %}')).toBeNull();
    expect(() => r('{{ a | explode }}', {})).toThrow(/Unknown filter/);
    expect(validateTemplate('{% while x %}')).toMatch(/Unknown tag/);
    expect(r('{{ constructor.constructor }}', {})).toBe('');
    expect(validateTemplate('{{ process.exit() }}')).toMatch(/Unexpected/);
  });
});

describe('document resolver integration', () => {
  it('keeps legacy templates working and adds smart syntax', () => {
    const out = resolveTemplateVariables(
      'Dear {{employee_name}}, CTC {{ salary.annualCtc | currency }}.{% for t in terms %} [{{ t.title }}]{% endfor %}{{unknown_var}}',
      { employee: { name: 'Asha & Co' }, salary: { annualCtc: 600000 }, extra: { terms: [{ title: 'Probation' }, { title: 'Notice' }] } }
    );
    expect(out).toBe('Dear Asha &amp; Co, CTC ₹6,00,000. [Probation] [Notice]');
  });

  it('falls back to plain replacement for templates with broken syntax', () => {
    expect(resolveTemplateVariables('{% if %} Hi {{employee_name}}', { employee: { name: 'Asha' } })).toBe('{% if %} Hi Asha');
  });

  it('web and backend engines are identical', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const a = readFileSync(path.join(here, '../src/modules/documentManagement/templateEngine.ts'), 'utf8');
    const b = readFileSync(path.join(here, '../../web/src/utils/templateEngine.ts'), 'utf8');
    expect(b).toBe(a);
  });
});
