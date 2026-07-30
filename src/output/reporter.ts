export type AppEvent = { version: 1; status: string; [key: string]: unknown };
export interface Reporter {
  info(message: string): void;
  warn(message: string): void;
  success(message: string): void;
  error(message: string): void;
  event(event: AppEvent): void;
}
export class HumanReporter implements Reporter {
  info(message: string): void {
    console.log(message);
  }
  warn(message: string): void {
    console.warn(`! ${message}`);
  }
  success(message: string): void {
    console.log(`✓ ${message}`);
  }
  error(message: string): void {
    console.error(`✗ ${message}`);
  }
  event(event: AppEvent): void {
    console.log(JSON.stringify(event));
  }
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
