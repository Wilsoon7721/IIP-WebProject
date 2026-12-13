// Writes design/er-diagram.md from schema.sql as one Mermaid ER diagram per schema; --check only compares
import { Parser } from '@dbml/core';
import { readFileSync, writeFileSync } from 'node:fs';

const SOURCE = 'schema.sql';
const TARGET = 'design/er-diagram.md';

const sql = readFileSync(SOURCE, 'utf8');
const database = new Parser().parse(sql, 'postgres');
const order = [...sql.matchAll(/CREATE SCHEMA (?:IF NOT EXISTS )?(\w+)/gi)].map((match) => match[1]);
const schemas = database.schemas.filter((schema) => schema.tables.length).sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
const refs = database.schemas.flatMap((schema) => schema.refs);
const tables = new Map(schemas.flatMap((schema) => schema.tables.map((table) => [`${schema.name}.${table.name}`, table])));

const entity = (qualified) => qualified.replace('.', '_');
const typeOf = (field) =>
  field.type.type_name
    .toLowerCase()
    .replace(/\(.*\)/, '')
    .replace('timestamp with time zone', 'timestamptz')
    .replace('character varying', 'varchar')
    .trim()
    .replace(/\s+/g, '_');

const primaryKey = (table) => new Set([...table.fields.filter((field) => field.pk).map((field) => field.name), ...(table.indexes.find((index) => index.pk)?.columns.map((column) => column.value) ?? [])]);
const unique = (table) => new Set([...table.fields.filter((field) => field.unique).map((field) => field.name), ...table.indexes.filter((index) => index.unique && index.columns.length === 1).map((index) => index.columns[0].value)]);

// Each foreign key, child side first
const keys = refs.map((ref) => {
  const [child, parent] = ref.endpoints[0].relation === '1' ? [ref.endpoints[1], ref.endpoints[0]] : ref.endpoints;
  return { child: `${child.schemaName}.${child.tableName}`, columns: child.fieldNames, parent: `${parent.schemaName}.${parent.tableName}`, parentColumns: parent.fieldNames };
});

const keyFlags = (qualified, table, field) => {
  const flags = [];
  if (primaryKey(table).has(field.name)) flags.push('PK');
  if (keys.some((key) => key.child === qualified && key.columns.includes(field.name))) flags.push('FK');
  if (unique(table).has(field.name) && !flags.includes('PK')) flags.push('UK');

  return flags.length ? ` ${flags.join(', ')}` : '';
};

const block = (qualified, fields) => [`  ${entity(qualified)}["${qualified}"] {`, ...fields.map((line) => `    ${line}`), '  }'];

const diagram = (schema) => {
  const own = schema.tables.map((table) => `${schema.name}.${table.name}`);
  const links = keys.filter((key) => own.includes(key.child));
  const outside = [...new Set(links.map((key) => key.parent).filter((parent) => !own.includes(parent)))];

  const lines = ['erDiagram'];
  for (const qualified of own) {
    const table = tables.get(qualified);
    lines.push(...block(qualified, table.fields.map((field) => `${typeOf(field)} ${field.name}${keyFlags(qualified, table, field)}`)));
  }
  // Tables from other schemas show only the columns these keys point at
  for (const qualified of outside) {
    const table = tables.get(qualified);
    const pointed = [...new Set(links.filter((key) => key.parent === qualified).flatMap((key) => key.parentColumns))];
    lines.push(...block(qualified, table.fields.filter((field) => pointed.includes(field.name)).map((field) => `${typeOf(field)} ${field.name} PK`)));
  }
  for (const key of links) {
    const child = tables.get(key.child);
    const required = key.columns.every((column) => child.fields.find((field) => field.name === column)?.not_null || primaryKey(child).has(column));
    const single = key.columns.length === 1 && unique(child).has(key.columns[0]);
    lines.push(`  ${entity(key.parent)} ${required ? '||' : '|o'}--${single ? 'o|' : 'o{'} ${entity(key.child)} : "${key.columns.join(', ')}"`);
  }
  return lines.join('\n');
};

const output = [
  '# ER diagram',
  '',
  `Generated from \`${SOURCE}\` by \`npm run er-diagram\`. Don't edit it by hand: change \`${SOURCE}\`, and the pre-commit hook regenerates this file.`,
  '',
  'Each schema has its own diagram. Tables from another schema appear with only the columns its foreign keys point at. Types are shortened (no lengths or time zones); `schema.sql` has the exact ones.',
  '',
  ...schemas.flatMap((schema) => [`## ${schema.name}`, '', '```mermaid', diagram(schema), '```', ''])
].join('\n');

if (!process.argv.includes('--check')) {
  writeFileSync(TARGET, output);
  console.log(`Wrote ${TARGET}`);
} else {
  let current = null;
  try {
    current = readFileSync(TARGET, 'utf8').replace(/\r\n/g, '\n');
  } catch {}

  if (current !== output) {
    console.error(current === null ? `${TARGET} is missing. Run npm run er-diagram.` : `${SOURCE} was changed and does not match ${TARGET}. Run npm run er-diagram.`);
    process.exit(1);
  }

  console.log(`${TARGET} matches ${SOURCE}.`);
}
