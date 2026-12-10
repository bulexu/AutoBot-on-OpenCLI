import { parseArgs } from 'node:util';
const { values } = parseArgs({ options: { title: { type: 'string' }, preview: { type: 'boolean' } } });
let stdin = '';
for await (const chunk of process.stdin.setEncoding('utf8')) stdin += chunk;
const config = JSON.parse(stdin || '{}');
// This example performs no external side effects in either mode.
console.log(JSON.stringify({ ok: true, data: { report: [{ title: values.title, status: config.resultLabel, mode: process.env.AUTOBOT_FLOW_MODE }] } }));
