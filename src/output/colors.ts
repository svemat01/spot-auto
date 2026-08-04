export type ColorStyle =
  | 'heading'
  | 'muted'
  | 'info'
  | 'success'
  | 'warn'
  | 'error'
  | 'add'
  | 'remove'
  | 'keep'
  | 'exclude';

export type Colorizer = (text: string, style: ColorStyle) => string;

const codes: Record<ColorStyle, string> = {
  heading: '\x1b[1m',
  muted: '\x1b[2m',
  info: '\x1b[36m',
  success: '\x1b[32m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
  add: '\x1b[32m',
  remove: '\x1b[31m',
  keep: '\x1b[34m',
  exclude: '\x1b[2m',
};

export function terminalColorsEnabled(): boolean {
  const noColor = process.env['NO_COLOR'];
  if (noColor !== undefined && noColor !== '') return false;
  const forceColor = process.env['FORCE_COLOR'];
  if (forceColor !== undefined && forceColor !== '0') return true;
  return process.stdout.isTTY ?? false;
}

export function createColorizer(enabled: boolean): Colorizer {
  if (!enabled) return (text) => text;
  return (text, style) => `${codes[style]}${text}\x1b[0m`;
}
