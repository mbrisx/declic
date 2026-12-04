export interface MockSetting {
  value: unknown;
  ability: unknown;
}

export interface MockCamera {
  state: {
    settings: Record<string, MockSetting>;
    liveView: boolean;
    busyUntil?: number;
    recording: boolean;
    movieMode: boolean;
    afPoint: { x: number; y: number };
    afDone: boolean;
    afActive: boolean;
    afStops: number;
    shutterAttempts?: number;
    shots: number;
    busyShots: number;
    files: string[];
    added: string[];
    focus: string[];
    requests: string[];
    meta: Record<string, Record<string, string>>;
    changed: Record<string, unknown>;
    pressed: boolean;
    bulbs: number[];
    angleOn: boolean;
    streaming: number;
    streamStopRequests?: number;
    functions: Record<string, { value: string; ability: string[] }>;
    names: Record<string, string>;
    datetime: string | null;
  };
  listen(port?: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

export function createMockCamera(options?: {
    mode?: 'm' | 'av';
    busyShots?: number;
    outOfFocus?: boolean;
    files?: string[];
    streamBlocksOthers?: boolean;
    streamFrames?: number;
    busyAfterShotMs?: number;
  }): MockCamera;
