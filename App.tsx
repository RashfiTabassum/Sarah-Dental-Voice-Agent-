
import React, { useState, useCallback, useRef, useEffect } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality, Type, FunctionDeclaration } from '@google/genai';
import { SessionStatus, AppointmentData } from './types';
import { decode, decodeAudioData, createPcmBlob } from './utils/audio-helpers';
import { AudioVisualizer } from './components/AudioVisualizer';

const SYSTEM_INSTRUCTION = `You are Sarah, the warm, human receptionist for 'BrightSmile Dental'. 

TONE: Professional, empathetic, and ultra-responsive. Use short, natural phrases.

GOAL: Help book appointments.
1. GREET: "BrightSmile Dental, Sarah speaking. How can I help you?"
2. BOOK: Collect Name, Reason, Date/Time, and Phone. 
3. TOOL: As soon as you have the 4 details, call 'proposeAppointment'.
4. CONFIRMATION DATA: When you receive a message starting with "SYSTEM_UPDATE: USER_CONFIRMED", you MUST treat the values provided in that message as the FINAL and CORRECT details, even if they differ from what was said earlier in the conversation.
5. FINAL SUMMARY: Read back the exact finalized details provided in the update to confirm the booking is successful, then ask if there is anything else.

IMPORTANT: Your words are displayed as live captions on the screen. Speak clearly and maintain a helpful persona.`;

const proposeAppointmentTool: FunctionDeclaration = {
  name: 'proposeAppointment',
  parameters: {
    type: Type.OBJECT,
    description: 'Shows booking summary.',
    properties: {
      patientName: { type: Type.STRING },
      reason: { type: Type.STRING },
      appointmentDate: { type: Type.STRING },
      phoneNumber: { type: Type.STRING },
    },
    required: ['patientName', 'reason', 'appointmentDate', 'phoneNumber'],
  },
};

const App: React.FC = () => {
  const [status, setStatus] = useState<SessionStatus>(SessionStatus.IDLE);
  const [error, setError] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [isBooked, setIsBooked] = useState(false);
  const [formData, setFormData] = useState<AppointmentData>({
    patientName: '', reason: '', appointmentDate: '', phoneNumber: ''
  });

  const [sarahText, setSarahText] = useState('');
  const sarahTextRef = useRef('');

  const audioContextsRef = useRef<{
    input: AudioContext | null;
    output: AudioContext | null;
    inputAnalyzer: AnalyserNode | null;
    outputAnalyzer: AnalyserNode | null;
    sources: Set<AudioBufferSourceNode>;
    nextStartTime: number;
    stream: MediaStream | null;
    scriptProcessor: ScriptProcessorNode | null;
  }>({
    input: null, output: null, inputAnalyzer: null, outputAnalyzer: null,
    sources: new Set(), nextStartTime: 0, stream: null, scriptProcessor: null
  });

  const sessionRef = useRef<any>(null);

  const cleanupAudio = useCallback(() => {
    const refs = audioContextsRef.current;
    if (refs.scriptProcessor) {
      refs.scriptProcessor.onaudioprocess = null;
      refs.scriptProcessor.disconnect();
    }
    refs.sources.forEach(s => { try { s.stop(); } catch (e) {} });
    refs.sources.clear();
    if (refs.stream) refs.stream.getTracks().forEach(t => t.stop());
    if (refs.input) refs.input.close().catch(() => {});
    if (refs.output) refs.output.close().catch(() => {});
    
    refs.input = null;
    refs.output = null;
    refs.inputAnalyzer = null;
    refs.outputAnalyzer = null;
    refs.scriptProcessor = null;
    refs.nextStartTime = 0;
    refs.stream = null;
    setIsSpeaking(false);
    setSarahText('');
    sarahTextRef.current = '';
  }, []);

  const startCall = async (isRetry = false) => {
    try {
      setStatus(isRetry ? SessionStatus.RECONNECTING : SessionStatus.CONNECTING);
      setError(null);
      if (!isRetry) {
        setIsBooked(false);
        setShowForm(false);
      }

      cleanupAudio();

      if ((window as any).aistudio) {
        if (!(await (window as any).aistudio.hasSelectedApiKey())) {
          await (window as any).aistudio.openSelectKey();
        }
      }

      const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      const outputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      
      await inputCtx.resume();
      await outputCtx.resume();

      const inputAnalyzer = inputCtx.createAnalyser();
      const outputAnalyzer = outputCtx.createAnalyser();
      
      audioContextsRef.current.input = inputCtx;
      audioContextsRef.current.output = outputCtx;
      audioContextsRef.current.inputAnalyzer = inputAnalyzer;
      audioContextsRef.current.outputAnalyzer = outputAnalyzer;

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioContextsRef.current.stream = stream;

      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      
      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-09-2025',
        config: {
          responseModalities: [Modality.AUDIO],
          tools: [{ functionDeclarations: [proposeAppointmentTool] }],
          outputAudioTranscription: {},
          inputAudioTranscription: {}, // Used to detect user turn and clear captions
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } }
          },
          systemInstruction: SYSTEM_INSTRUCTION,
        },
        callbacks: {
          onopen: () => {
            setStatus(SessionStatus.ACTIVE);
            const source = inputCtx.createMediaStreamSource(stream);
            const scriptProcessor = inputCtx.createScriptProcessor(1024, 1, 1);
            audioContextsRef.current.scriptProcessor = scriptProcessor;
            
            scriptProcessor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              const pcmBlob = createPcmBlob(inputData);
              sessionPromise.then(s => s.sendRealtimeInput({ media: pcmBlob })).catch(() => {});
            };

            source.connect(inputAnalyzer);
            inputAnalyzer.connect(scriptProcessor);
            scriptProcessor.connect(inputCtx.destination);

            sessionPromise.then(s => s.sendRealtimeInput({ 
              text: isRetry ? "Sarah, say hello again." : "Start call." 
            }));
          },
          onmessage: async (message: LiveServerMessage) => {
            if (message.serverContent?.outputTranscription) {
              const text = message.serverContent.outputTranscription.text;
              sarahTextRef.current += text;
              setSarahText(sarahTextRef.current);
            }

            if (message.serverContent?.inputTranscription) {
                sarahTextRef.current = '';
                setSarahText('');
            }

            if (message.toolCall) {
              for (const fc of message.toolCall.functionCalls) {
                if (fc.name === 'proposeAppointment') {
                  const args = fc.args as any;
                  setFormData({
                    patientName: args.patientName || '',
                    reason: args.reason || '',
                    appointmentDate: args.appointmentDate || '',
                    phoneNumber: args.phoneNumber || ''
                  });
                  setShowForm(true);
                  sessionPromise.then(s => s.sendToolResponse({
                    functionResponses: { id: fc.id, name: fc.name, response: { status: "Form displayed to user for editing." } }
                  }));
                }
              }
            }

            const audioData = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (audioData) {
              const refs = audioContextsRef.current;
              if (refs.output) {
                setIsSpeaking(true);
                refs.nextStartTime = Math.max(refs.nextStartTime, refs.output.currentTime + 0.02);
                
                try {
                  const buffer = await decodeAudioData(decode(audioData), refs.output, 24000, 1);
                  const source = refs.output.createBufferSource();
                  source.buffer = buffer;
                  source.connect(refs.outputAnalyzer!);
                  refs.outputAnalyzer!.connect(refs.output.destination);
                  
                  source.onended = () => {
                    refs.sources.delete(source);
                    if (refs.sources.size === 0) setIsSpeaking(false);
                  };
                  
                  source.start(refs.nextStartTime);
                  refs.nextStartTime += buffer.duration;
                  refs.sources.add(source);
                } catch (err) { console.error('Audio playback error:', err); }
              }
            }

            if (message.serverContent?.interrupted) {
              const refs = audioContextsRef.current;
              refs.sources.forEach(s => { try { s.stop(); } catch (e) {} });
              refs.sources.clear();
              refs.nextStartTime = 0;
              setIsSpeaking(false);
              setSarahText('');
              sarahTextRef.current = '';
            }
          },
          onerror: async (e: any) => {
            if (status !== SessionStatus.IDLE) {
              setError("Sarah's connection flickered...");
              setTimeout(() => startCall(true), 1000);
            }
          },
          onclose: () => {
            if (status !== SessionStatus.RECONNECTING) {
              setStatus(SessionStatus.IDLE);
              cleanupAudio();
            }
          }
        }
      });
      sessionRef.current = await sessionPromise;
    } catch (err: any) {
      setError("Sarah is offline. Try again.");
      setStatus(SessionStatus.ERROR);
      cleanupAudio();
    }
  };

  const confirmBooking = () => {
    setIsBooked(true);
    setShowForm(false);
    
    // We send a SYSTEM_UPDATE with the FINAL details to force the model to ignore any stale data from earlier parts of the conversation.
    const finalDataString = `SYSTEM_UPDATE: USER_CONFIRMED.
    The user has manually corrected and confirmed these FINAL details. Use ONLY these values:
    - Name: ${formData.patientName}
    - Reason: ${formData.reason}
    - Date/Time: ${formData.appointmentDate}
    - Phone: ${formData.phoneNumber}
    
    Sarah, acknowledge that the booking is finalized, read these EXACT details back clearly, and ask if there's anything else you can do.`;

    sessionRef.current?.sendRealtimeInput({ text: finalDataString });
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] flex flex-col items-center justify-center p-4">
      <div className="max-w-md w-full bg-white rounded-[3rem] shadow-[0_40px_100px_-20px_rgba(0,0,0,0.15)] overflow-hidden flex flex-col relative min-h-[680px] border border-slate-100">
        
        {(status === SessionStatus.RECONNECTING || error) && (
          <div className="absolute top-6 left-1/2 -translate-x-1/2 z-50 bg-slate-900 text-white text-[10px] font-black px-4 py-2 rounded-full shadow-2xl flex items-center gap-2">
            <div className="w-1.5 h-1.5 bg-blue-400 rounded-full animate-ping"></div>
            {error || "STABILIZING..."}
          </div>
        )}

        <div className="bg-blue-600 p-10 text-center text-white shrink-0 relative">
          <h1 className="text-2xl font-black tracking-tight">BrightSmile Dental</h1>
          <div className="flex items-center justify-center gap-2 mt-2">
            <div className="w-2 h-2 bg-green-400 rounded-full animate-pulse"></div>
            <p className="text-blue-50 text-[10px] font-black uppercase tracking-[0.2em]">Patient Receptionist</p>
          </div>
        </div>

        <div className="flex-1 p-8 flex flex-col">
          {!showForm && (
            <div className="text-center flex-1 flex flex-col justify-center relative">
              <div className="relative inline-block mb-10 mx-auto">
                <div className={`w-32 h-32 rounded-full border-8 transition-all duration-700 flex items-center justify-center overflow-hidden bg-slate-50 ${status === SessionStatus.ACTIVE ? 'scale-105 border-blue-500 shadow-xl ring-8 ring-blue-50' : 'border-slate-100 opacity-20 grayscale'}`}>
                  <img 
                    src="https://images.unsplash.com/photo-1594824476967-48c8b964273f?auto=format&fit=crop&q=80&w=400&h=400" 
                    alt="Sarah" 
                    className="w-full h-full object-cover"
                  />
                </div>
              </div>

              <div className="min-h-[100px] flex items-center justify-center mb-6">
                {sarahText ? (
                  <div className="animate-in fade-in slide-in-from-bottom-2 duration-500">
                    <p className="text-slate-800 text-lg font-bold leading-tight px-4 tracking-tight">
                      "{sarahText}"
                    </p>
                  </div>
                ) : (
                  <div className="opacity-0 h-4">.</div>
                )}
              </div>

              <div className="space-y-1 mb-8">
                 <h2 className="text-sm font-black text-slate-400 uppercase tracking-[0.2em]">
                  {status === SessionStatus.ACTIVE ? (isSpeaking ? "Sarah is Speaking" : "Listening...") : "Sarah is Offline"}
                </h2>
              </div>

              <div className="mt-2">
                <AudioVisualizer 
                  isActive={status === SessionStatus.ACTIVE} 
                  analyzer={isSpeaking ? audioContextsRef.current.outputAnalyzer : audioContextsRef.current.inputAnalyzer} 
                />
              </div>
            </div>
          )}

          {showForm && (
            <div className="bg-slate-50 rounded-[2.5rem] p-8 border border-slate-100 flex-1 flex flex-col mb-6 animate-in zoom-in-95 duration-300">
              <h3 className="text-xl font-black text-slate-800 mb-8 flex items-center gap-3">
                 <div className="w-1.5 h-6 bg-blue-600 rounded-full"></div>
                 Booking Summary
              </h3>
              
              <div className="space-y-4 flex-1 overflow-y-auto pr-2">
                {[
                  { label: "Patient", key: "patientName" },
                  { label: "Service", key: "reason" },
                  { label: "Schedule", key: "appointmentDate" },
                  { label: "Phone", key: "phoneNumber" }
                ].map((field) => (
                  <div key={field.key}>
                    <label className="text-[10px] uppercase font-black text-slate-400 tracking-widest ml-2 mb-1.5 block">{field.label}</label>
                    <input 
                      type="text" 
                      value={(formData as any)[field.key]} 
                      onChange={e => setFormData({...formData, [field.key]: e.target.value})} 
                      className="w-full bg-white border-2 border-slate-100 rounded-xl px-4 py-3 text-slate-700 font-bold focus:border-blue-500 focus:outline-none transition-all shadow-sm" 
                    />
                  </div>
                ))}
              </div>
              
              <div className="pt-6">
                <button 
                  onClick={confirmBooking} 
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white font-black py-4 rounded-2xl shadow-xl shadow-blue-100 transition-all active:scale-95"
                >
                  Confirm Booking
                </button>
              </div>
            </div>
          )}

          <div className="mt-auto">
            {(status === SessionStatus.IDLE || status === SessionStatus.ERROR) && (
              <button
                onClick={() => startCall()}
                className="w-full bg-blue-600 hover:bg-blue-700 text-white font-black py-6 px-10 rounded-[2rem] flex items-center justify-center gap-4 transition-all active:scale-95 shadow-2xl shadow-blue-100"
              >
                <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 20 20"><path d="M2 3a1 1 0 011-1h2.153a1 1 0 01.986.836l.74 4.435a1 1 0 01-.54 1.06l-1.548.773a11.037 11.037 0 005.505 5.505l.773-1.548a1 1 0 011.06-.539l4.435.74a1 1 0 01.836.986V17a1 1 0 01-1 1h-2C7.82 18 2 12.18 2 5V3z" /></svg>
                <span className="text-xl">Call Sarah</span>
              </button>
            )}

            {(status === SessionStatus.ACTIVE || status === SessionStatus.RECONNECTING) && !showForm && (
              <button
                onClick={() => { sessionRef.current?.close(); setStatus(SessionStatus.IDLE); }}
                className="w-full bg-white hover:bg-red-50 hover:text-red-600 text-slate-400 font-black py-5 rounded-[2rem] transition-all active:scale-95 flex items-center justify-center gap-3 border-2 border-slate-100 hover:border-red-100"
              >
                <div className="w-2 h-2 bg-red-500 rounded-full"></div>
                <span className="uppercase tracking-widest text-sm">Hang Up</span>
              </button>
            )}
          </div>
        </div>

        <div className="bg-slate-50/50 p-4 border-t border-slate-100 text-center shrink-0">
           <p className="text-[9px] font-black text-slate-400 uppercase tracking-[0.4em]">Sarah AI Assistant • Real-Time Captions</p>
        </div>
      </div>
    </div>
  );
};

export default App;
