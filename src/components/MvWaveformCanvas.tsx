/// <reference types="@webgpu/types" />
import { useEffect, useRef, useState } from 'react';

export function MvWaveformCanvas({ peaks, width }: { peaks: number[]; width: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [renderer, setRenderer] = useState('正在初始化');
  useEffect(() => {
    let cancelled = false;
    let device: GPUDevice | undefined;
    const container = host.current!;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:170px;pointer-events:none';
    container.replaceChildren(canvas);
    function draw2d() {
      const replacement = document.createElement('canvas');
      replacement.style.cssText = canvas.style.cssText;
      replacement.width = Math.min(8000, Math.round(width)); replacement.height = 170;
      container.replaceChildren(replacement);
      const ctx = replacement.getContext('2d')!;
      ctx.strokeStyle = '#9cddd8'; ctx.lineWidth = Math.max(0.7, replacement.width / peaks.length * 0.7);
      ctx.beginPath();
      peaks.forEach((peak, index) => { const x = (index + 0.5) / peaks.length * replacement.width; const h = Math.max(0.7, peak * 58); ctx.moveTo(x, 95 - h); ctx.lineTo(x, 95 + h); });
      ctx.stroke(); setRenderer('Canvas 2D');
    }
    void (async () => {
      try {
        const adapter = await navigator.gpu?.requestAdapter();
        if (cancelled) return;
        if (!adapter) { draw2d(); return; }
        device = await adapter.requestDevice();
        if (cancelled) { device.destroy(); return; }
        canvas.width = Math.min(device.limits.maxTextureDimension2D, 8000, Math.round(width)); canvas.height = 170;
        const context = canvas.getContext('webgpu')!;
        const format = navigator.gpu.getPreferredCanvasFormat();
        context.configure({ device, format, alphaMode: 'premultiplied' });
        const module = device.createShaderModule({ code: `
          @vertex fn vertex(@location(0) position: vec2f) -> @builtin(position) vec4f { return vec4f(position, 0.0, 1.0); }
          @fragment fn fragment() -> @location(0) vec4f { return vec4f(0.612, 0.867, 0.847, 1.0); }
        ` });
        const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vertex', buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }] }, fragment: { module, entryPoint: 'fragment', targets: [{ format }] }, primitive: { topology: 'triangle-list' } });
        const vertices = new Float32Array(peaks.length * 12);
        peaks.forEach((peak, index) => {
          const center = (index + 0.5) / peaks.length * 2 - 1;
          const halfWidth = Math.max(0.7 / canvas.width, 0.65 / peaks.length);
          const h = Math.max(0.7, peak * 58);
          const top = 1 - (95 - h) / 85; const bottom = 1 - (95 + h) / 85;
          vertices.set([center-halfWidth, top, center+halfWidth, top, center-halfWidth, bottom, center-halfWidth, bottom, center+halfWidth, top, center+halfWidth, bottom], index * 12);
        });
        if (!vertices.byteLength) { setRenderer('WebGPU'); return; }
        const buffer = device.createBuffer({ size: vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(buffer, 0, vertices);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(pipeline); pass.setVertexBuffer(0, buffer); pass.draw(peaks.length * 6); pass.end();
        device.queue.submit([encoder.finish()]); setRenderer('WebGPU');
      } catch {
        if (!cancelled) draw2d();
      }
    })();
    return () => { cancelled = true; device?.destroy(); canvas.remove(); };
  }, [peaks, width]);
  return <div ref={host} data-testid="audio-waveform" data-renderer={renderer} data-peaks={peaks.length} aria-label={`母带波形 · ${renderer}`} style={{ position: 'absolute', top: 30, left: 0, width, height: 170, pointerEvents: 'none' }} />;
}
