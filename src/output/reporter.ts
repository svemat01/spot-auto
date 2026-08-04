import { createColorizer, terminalColorsEnabled, type Colorizer } from './colors';

export type AppEvent = { version: 1; status: string; [key: string]: unknown };
export interface Reporter {
  info(message: string): void;
  warn(message: string): void;
  success(message: string): void;
  error(message: string): void;
  event(event: AppEvent): void;
}
export class HumanReporter implements Reporter {
  private readonly colorize: Colorizer;

  constructor(colorsEnabled = terminalColorsEnabled()) {
    this.colorize = createColorizer(colorsEnabled);
  }

  info(message: string): void {
    console.log(message);
  }
  warn(message: string): void {
    console.warn(this.colorize(`! ${message}`, 'warn'));
  }
  success(message: string): void {
    console.log(this.colorize(`✓ ${message}`, 'success'));
  }
  error(message: string): void {
    console.error(this.colorize(`✗ ${message}`, 'error'));
  }
  event(): void {}
}
export class JsonReporter implements Reporter {
  info(): void {}
  warn(): void {}
  success(): void {}
  error(): void {}
  event(event: AppEvent): void {
    console.log(JSON.stringify(event));
  }
}
export class QuietReporter implements Reporter {
  info(): void {}
  warn(): void {}
  success(): void {}
  error(): void {}
  event(): void {}
}
