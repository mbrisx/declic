export interface MockSetting {
  value: unknown;
  ability: unknown;
}

export interface MockCamera {
  state: {
    settings: Record<string, MockSetting>;
    liveView: boolean;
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
  };
  listen(port?: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

export function createMockCamera(options?: { mode?: 'm' | 'av'; busyShots?: number; outOfFocus?: boolean }): MockCamera;
