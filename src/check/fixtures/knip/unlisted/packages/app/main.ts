import type { Options } from 'yaml';
import { parse } from 'yaml';

export const options: Options = {};
console.log(parse('a: 1'));
