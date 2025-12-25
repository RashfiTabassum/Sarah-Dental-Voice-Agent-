
export enum SessionStatus {
  IDLE = 'IDLE',
  CONNECTING = 'CONNECTING',
  ACTIVE = 'ACTIVE',
  RECONNECTING = 'RECONNECTING',
  ERROR = 'ERROR'
}

export interface AppointmentData {
  patientName: string;
  reason: string;
  appointmentDate: string;
  phoneNumber: string;
}

export interface AudioProcessingRefs {
  inputAudioContext: AudioContext | null;
  outputAudioContext: AudioContext | null;
  stream: MediaStream | null;
  nextStartTime: number;
}
