import React, { useEffect, useState, useRef } from 'react';

interface AudioVisualizerProps {
  isActive: boolean;
  analyzer?: AnalyserNode | null;
}

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({ isActive, analyzer }) => {
  const [dataArray, setDataArray] = useState<Uint8Array>(new Uint8Array(0));
  // Added undefined as initial value to fix 'Expected 1 arguments, but got 0' error.
  const animationFrameRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!isActive || !analyzer) {
      setDataArray(new Uint8Array(0));
      return;
    }

    const bufferLength = analyzer.frequencyBinCount;
    const data = new Uint8Array(bufferLength);

    const update = () => {
      analyzer.getByteFrequencyData(data);
      // We only take a subset of the data for visual appeal
      setDataArray(new Uint8Array(data.slice(0, 32)));
      animationFrameRef.current = requestAnimationFrame(update);
    };

    update();

    return () => {
      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current!);
    };
  }, [isActive, analyzer]);

  return (
    <div className="flex items-center justify-center gap-1 h-24 w-full">
      {isActive ? (
        Array.from({ length: 16 }).map((_, i) => {
          const value = dataArray[i * 2] || 0;
          const height = Math.max(8, (value / 255) * 80);
          return (
            <div
              key={i}
              className="w-1.5 bg-blue-500 rounded-full visualizer-bar"
              style={{ height: `${height}px`, opacity: 0.6 + (value / 255) * 0.4 }}
            />
          );
        })
      ) : (
        <div className="flex gap-1">
          {Array.from({ length: 16 }).map((_, i) => (
            <div key={i} className="w-1.5 h-2 bg-slate-200 rounded-full" />
          ))}
        </div>
      )}
    </div>
  );
};