import { base } from './config/knip.ts';

export default base({
  entry: [
    'src/cli.ts',
    'src/review/page/app.ts',
    'config/*.ts',
    '*.config.ts',
    'evals/lib/run.ts',
    'evals/cases/*/checks/*.ts',
  ],
  ignore: ['src/**/fixtures/**', 'shapes/**'],
});
