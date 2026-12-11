"use client";

import type Kawarp from "@kawarp/core";
import { useEffect, useRef } from "react";

type AlbumLiquidBackgroundProps = {
  cover: string;
  analyser: AnalyserNode | null;
  reactToMusic: boolean;
};

const BASE_MOTION = {
  animationSpeed: 0.85,
  warpIntensity: 1,
  scale: 1.15
};

export default function AlbumLiquidBackground({ cover, analyser, reactToMusic }: AlbumLiquidBackgroundProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reloadCoverRef = useRef<(() => void) | null>(null);
  const syncMotionModeRef = useRef<(() => void) | null>(null);
  const coverRef = useRef(cover);
  const analyserRef = useRef(analyser);
  const reactToMusicRef = useRef(reactToMusic);
  coverRef.current = cover;
  analyserRef.current = analyser;
  reactToMusicRef.current = reactToMusic;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let disposed = false;
    let renderer: Kawarp | null = null;
    let started = false;
    let loadedCover = "";
    let energyFrame = 0;
    let lastEnergyUpdate = 0;
    let smoothedEnergy = 0;
    let waveform = new Uint8Array(0);
    let loadQueue = Promise.resolve();
    const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const resizeCanvas = () => {
      const { width, height } = canvas.getBoundingClientRect();
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
      const pixelWidth = Math.max(1, Math.round(width * pixelRatio));
      const pixelHeight = Math.max(1, Math.round(height * pixelRatio));
      if (canvas.width === pixelWidth && canvas.height === pixelHeight) return;
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      renderer?.resize();
      if (motionPreference.matches) renderer?.renderFrame();
    };
    const resizeObserver = new ResizeObserver(resizeCanvas);

    const showLiquid = () => {
      canvas.classList.add("is-ready");
      canvas.parentElement?.classList.add("has-liquid-background");
    };

    const showCoverFallback = () => {
      canvas.classList.remove("is-ready");
      canvas.parentElement?.classList.remove("has-liquid-background");
    };

    const updateMotion = () => {
      if (!renderer) return;
      if (motionPreference.matches) {
        window.cancelAnimationFrame(energyFrame);
        energyFrame = 0;
        renderer.setOptions({ animationSpeed: 0, transitionDuration: 0 });
        renderer.stop();
        started = false;
        renderer.renderFrame();
      } else {
        renderer.setOptions({ ...BASE_MOTION, transitionDuration: 1000 });
        renderer.start();
        started = true;
        startEnergyMotion();
      }
    };

    const updateEnergyMotion = (timestamp: number) => {
      if (disposed) return;
      if (motionPreference.matches) {
        energyFrame = 0;
        return;
      }
      const currentRenderer = renderer;
      const currentAnalyser = analyserRef.current;
      if (
        currentRenderer &&
        currentAnalyser &&
        started &&
        timestamp - lastEnergyUpdate >= 80
      ) {
        if (waveform.length !== currentAnalyser.fftSize) {
          waveform = new Uint8Array(currentAnalyser.fftSize);
        }
        currentAnalyser.getByteTimeDomainData(waveform);
        let energySquares = 0;
        waveform.forEach((sample) => {
          const amplitude = (sample - 128) / 128;
          energySquares += amplitude * amplitude;
        });
        const energy = Math.min(1, Math.sqrt(energySquares / waveform.length) * 5);
        const response = energy > smoothedEnergy ? 0.18 : 0.08;
        smoothedEnergy += (energy - smoothedEnergy) * response;
        currentRenderer.setOptions({
          animationSpeed: 0.85 + smoothedEnergy * 1.8,
          warpIntensity: 0.94 + smoothedEnergy * 0.06,
          scale: 1.12 + smoothedEnergy * 0.16
        });
        lastEnergyUpdate = timestamp;
      }
      if (!currentAnalyser || !reactToMusicRef.current) {
        energyFrame = 0;
        return;
      }
      energyFrame = window.requestAnimationFrame(updateEnergyMotion);
    };

    const startEnergyMotion = () => {
      if (
        !motionPreference.matches &&
        reactToMusicRef.current &&
        renderer &&
        started &&
        analyserRef.current &&
        !energyFrame
      ) {
        energyFrame = window.requestAnimationFrame(updateEnergyMotion);
      }
    };

    const syncMotionMode = () => {
      if (!renderer || motionPreference.matches) return;
      window.cancelAnimationFrame(energyFrame);
      energyFrame = 0;
      smoothedEnergy = 0;
      renderer.setOptions({
        ...BASE_MOTION,
        transitionDuration: 1000
      });
      startEnergyMotion();
    };

    syncMotionModeRef.current = syncMotionMode;

    const loadLatestCover = async () => {
      while (!disposed && renderer) {
        const target = renderer;
        const image = coverRef.current;
        if (!image || image === loadedCover) return;
        try {
          await target.loadImage(image);
        } catch (error) {
          if (!disposed && coverRef.current === image) {
            console.warn("Could not render the album cover as a liquid background; showing the cover instead.", error);
            showCoverFallback();
          }
          return;
        }
        if (disposed || renderer !== target) return;
        loadedCover = image;
        if (coverRef.current === image) {
          showLiquid();
          if (motionPreference.matches) target.renderFrame();
          else if (!started) {
            target.start();
            started = true;
          }
          startEnergyMotion();
          return;
        }
      }
    };

    const scheduleCoverLoad = () => {
      loadQueue = loadQueue.then(loadLatestCover);
    };

    motionPreference.addEventListener("change", updateMotion);
    window.addEventListener("resize", resizeCanvas);
    reloadCoverRef.current = scheduleCoverLoad;
    void import("@kawarp/core")
      .then(({ default: KawarpRenderer }) => {
        if (disposed) return;
        renderer = new KawarpRenderer(canvas, {
          warpIntensity: BASE_MOTION.warpIntensity,
          blurPasses: 8,
          animationSpeed: motionPreference.matches ? 0 : BASE_MOTION.animationSpeed,
          transitionDuration: motionPreference.matches ? 0 : 1000,
          saturation: 1.5,
          dithering: 0.008,
          tintIntensity: 0,
          scale: BASE_MOTION.scale
        });
        resizeObserver.observe(canvas);
        resizeCanvas();
        startEnergyMotion();
        scheduleCoverLoad();
      })
      .catch((error: unknown) => {
        if (disposed) return;
        console.warn("Could not initialize the liquid album background; showing the cover instead.", error);
        showCoverFallback();
      });

    return () => {
      disposed = true;
      motionPreference.removeEventListener("change", updateMotion);
      window.removeEventListener("resize", resizeCanvas);
      resizeObserver.disconnect();
      window.cancelAnimationFrame(energyFrame);
      reloadCoverRef.current = null;
      syncMotionModeRef.current = null;
      renderer?.stop();
      renderer?.dispose();
      showCoverFallback();
    };
  }, []);

  useEffect(() => {
    reloadCoverRef.current?.();
  }, [cover]);

  useEffect(() => {
    syncMotionModeRef.current?.();
  }, [analyser, reactToMusic]);

  return <canvas ref={canvasRef} className="album-liquid-canvas" aria-hidden="true" />;
}
