type DaemonLoggerOptions = {
  infoStream?: NodeJS.WritableStream;
  warnStream?: NodeJS.WritableStream;
  errorStream?: NodeJS.WritableStream;
};

export class DaemonLogger {
  private readonly infoStream: NodeJS.WritableStream;
  private readonly warnStream: NodeJS.WritableStream;
  private readonly errorStream: NodeJS.WritableStream;

  constructor(options: DaemonLoggerOptions = {}) {
    this.infoStream = options.infoStream ?? process.stdout;
    this.warnStream = options.warnStream ?? process.stdout;
    this.errorStream = options.errorStream ?? process.stderr;
  }

  info(message: string, details?: Record<string, unknown>): void {
    this.write(this.infoStream, "INFO", message, details);
  }

  warn(message: string, details?: Record<string, unknown>): void {
    this.write(this.warnStream, "WARN", message, details);
  }

  error(message: string, details?: Record<string, unknown>): void {
    this.write(this.errorStream, "ERROR", message, details);
  }

  private write(
    stream: NodeJS.WritableStream,
    level: string,
    message: string,
    details?: Record<string, unknown>
  ): void {
    const line = {
      ts: new Date().toISOString(),
      level,
      message,
      ...(details ? { details } : {})
    };

    stream.write(`${JSON.stringify(line)}\n`);
  }
}
