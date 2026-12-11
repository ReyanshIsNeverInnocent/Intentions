"use client";

import type Kawarp from "@kawarp/core";
import { useEffect, useRef } from "react";

type AlbumLiquidBackgroundProps = {
  cover: string;
};

export default function AlbumLiquidBackground({ cover }: AlbumLiquidBackgroundProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reloadCoverRef = useRef<(() => void) | null>(null);
  const coverRef = useRef(cover);
  coverRef.current = cover;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let disposed = false;
    let renderer: Kawarp | null = null;
    let started = false;
    let loadedCover = "";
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
        renderer.setOptions({ animationSpeed: 0, transitionDuration: 0 });
        renderer.stop();
        started = false;
        renderer.renderFrame();
      } else {
        renderer.setOptions({ animationSpeed: 0.1, transitionDuration: 1000 });
        renderer.start();
        started = true;
      }
    };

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
          warpIntensity: 1,
          blurPasses: 8,
          animationSpeed: motionPreference.matches ? 0 : 0.1,
          transitionDuration: motionPreference.matches ? 0 : 1000,
          saturation: 1.5,
          dithering: 0.008,
          tintIntensity: 0,
          scale: 1
        });
        resizeObserver.observe(canvas);
        resizeCanvas();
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
      reloadCoverRef.current = null;
      renderer?.stop();
      renderer?.dispose();
      showCoverFallback();
    };
  }, []);

  useEffect(() => {
    reloadCoverRef.current?.();
  }, [cover]);

  return <canvas ref={canvasRef} className="album-liquid-canvas" aria-hidden="true" />;
}
