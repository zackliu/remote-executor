export class ExecutorLogger {
  info(message: string, details?: Record<string, unknown>): void {
    this.write("INFO", message, details);
  }

  warn(message: string, details?: Record<string, unknown>): void {
    this.write("WARN", message, details);
  }

  error(message: string, details?: Record<string, unknown>): void {
    this.write("ERROR", message, details);
  }

  private write(level: string, message: string, details?: Record<string, unknown>): void {
    const line = {
      ts: new Date().toISOString(),
      level,
      message,
      ...(details ? { details } : {})
    };

    const output = JSON.stringify(line);
    if (level === "ERROR") {
      console.error(output);
      return;
    }

    console.log(output);
  }
}
