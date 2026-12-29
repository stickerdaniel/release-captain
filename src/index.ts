import { SYSTEM_CLOCK } from './github';
import { run } from './main';

process.exit(await run({ env: process.env, fetch, clock: SYSTEM_CLOCK, print: (line) => console.log(line) }));
