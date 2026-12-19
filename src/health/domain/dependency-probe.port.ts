export interface ProbeResult {
  name: string;
  healthy: boolean;
  reason?: string;
}

export interface DependencyProbe {
  readonly name: string;
  check(): Promise<ProbeResult>;
}

export const DEPENDENCY_PROBES_TOKEN = Symbol('DEPENDENCY_PROBES_TOKEN');
