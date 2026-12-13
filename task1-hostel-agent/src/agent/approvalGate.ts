export type ApprovalPrompt = (summary: string) => Promise<boolean>;

export class ApprovalGate {
  private readonly approvalTools: Set<string>;

  constructor(approvalTools: string[], private readonly prompt: ApprovalPrompt) {
    this.approvalTools = new Set(approvalTools);
  }

  async run<T>(toolName: string, args: unknown, execute: (approved: boolean) => Promise<T>): Promise<T | string> {
    if (!this.approvalTools.has(toolName)) return execute(false);

    const summary = `${toolName}: ${JSON.stringify(args)}`;
    if (!(await this.prompt(summary))) {
      return "The request was not approved, so no change was made.";
    }
    return execute(true);
  }
}
