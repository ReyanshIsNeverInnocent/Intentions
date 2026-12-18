"use client";

import {
  AudioLines,
  Heart,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Settings2,
  Volume1,
  Volume2,
  VolumeX,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parse as parseYaml } from "yaml";
import AlbumLiquidBackground from "@/components/AlbumLiquidBackground";
import {
  EMPTY_LYRIC_LINE,
  PLAYER_BRAND_TAGLINE,
  PLAYER_FOOTER_NOTE,
  PLAYER_LIKED_TRACKS_STORAGE_KEY,
  PLAYER_SETTINGS_STORAGE_KEY
} from "@/config/player";
import { tracks } from "@/data/tracks";
import type { LyricLine, LyricWord, Track } from "@/types/music";

type PropsWithTrack = { track: Track };

const CROSSFADE_SECONDS = [0, 2, 4, 6, 8] as const;
type CrossfadeSeconds = (typeof CROSSFADE_SECONDS)[number];
type MusicFilter = "original" | "warm" | "bass" | "bright";

type PlayerSettings = {
  saveLikedSongs: boolean;
  crossfadeSeconds: CrossfadeSeconds;
  musicFilter: MusicFilter;
  reactBackgroundToMusic: boolean;
};

const DEFAULT_SETTINGS: PlayerSettings = {
  saveLikedSongs: true,
  crossfadeSeconds: 4,
  musicFilter: "original",
  reactBackgroundToMusic: true
};

type AudioGraph = {
  context: AudioContext;
  deckGains: [GainNode, GainNode];
  masterGain: GainNode;
  filters: [BiquadFilterNode, BiquadFilterNode, BiquadFilterNode];
  analyser: AnalyserNode;
};

const MUSIC_FILTERS: Record<MusicFilter, { label: string; gains: [number, number, number] }> = {
  original: { label: "Original", gains: [0, 0, 0] },
  warm: { label: "Warm", gains: [3, 1, -2] },
  bass: { label: "Bass boost", gains: [6, 1, 0] },
  bright: { label: "Bright", gains: [-1, 1, 4] }
};

function isMusicFilter(value: unknown): value is MusicFilter {
  return value === "original" || value === "warm" || value === "bass" || value === "bright";
}

function applyMusicFilter(graph: AudioGraph, preset: MusicFilter) {
  const [low, mid, high] = graph.filters;
  const [lowGain, midGain, highGain] = MUSIC_FILTERS[preset].gains;
  const now = graph.context.currentTime;
  low.gain.setTargetAtTime(lowGain, now, 0.04);
  mid.gain.setTargetAtTime(midGain, now, 0.04);
  high.gain.setTargetAtTime(highGain, now, 0.04);
}

function createShuffleBag(currentTrackId: string): string[] {
  const bag = tracks.filter((track) => track.id !== currentTrackId).map((track) => track.id);
  for (let index = bag.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [bag[index], bag[swapIndex]] = [bag[swapIndex], bag[index]];
  }
  return bag;
}

function normalizeSettings(value: unknown): PlayerSettings {
  if (typeof value !== "object" || value === null) return DEFAULT_SETTINGS;
  const saved = value as Record<string, unknown>;
  const crossfadeSeconds = CROSSFADE_SECONDS.find((seconds) => seconds === saved.crossfadeSeconds);
  return {
    saveLikedSongs: typeof saved.saveLikedSongs === "boolean" ? saved.saveLikedSongs : DEFAULT_SETTINGS.saveLikedSongs,
    crossfadeSeconds: crossfadeSeconds ?? DEFAULT_SETTINGS.crossfadeSeconds,
    musicFilter: isMusicFilter(saved.musicFilter) ? saved.musicFilter : DEFAULT_SETTINGS.musicFilter,
    reactBackgroundToMusic: typeof saved.reactBackgroundToMusic === "boolean"
      ? saved.reactBackgroundToMusic
      : DEFAULT_SETTINGS.reactBackgroundToMusic
  };
}

function parseLrc(content: string): LyricLine[] {
  return content.replace(/^\uFEFF/, "").replace(/\r/g, "").trimEnd().split("\n").map((line) => {
    if (!line.trim()) return { time: null, text: EMPTY_LYRIC_LINE };
    const match = line.match(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\](.*)$/);
    if (!match) return { time: null, text: line.trim() };
    const minutes = Number(match[1]);
    const seconds = Number(match[2]);
    const fraction = match[3] ? Number(`0.${match[3]}`) : 0;
    return {
      time: minutes * 60 + seconds + fraction,
      text: match[4].trim() || EMPTY_LYRIC_LINE
    };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseYamlLyrics(content: string): LyricLine[] {
  const document: unknown = parseYaml(content);
  if (!isRecord(document) || !Array.isArray(document.lines)) {
    throw new Error("Invalid YAML lyrics document.");
  }

  const rawLines = document.lines;
  const metadataDurationMs =
    isRecord(document.metadata) &&
    typeof document.metadata.duration_ms === "number" &&
    Number.isFinite(document.metadata.duration_ms) &&
    document.metadata.duration_ms > 0
      ? document.metadata.duration_ms
      : undefined;

  return rawLines.map((value, lineIndex): LyricLine => {
    if (
      !isRecord(value) ||
      typeof value.text !== "string" ||
      typeof value.start_ms !== "number" ||
      !Number.isFinite(value.start_ms) ||
      value.start_ms < 0
    ) {
      throw new Error("Invalid YAML lyric line.");
    }

    const startMs = value.start_ms;
    const endMs = typeof value.end_ms === "number" && Number.isFinite(value.end_ms)
      ? value.end_ms
      : undefined;
    if (value.end_ms !== undefined && (endMs === undefined || endMs < startMs)) {
      throw new Error("Invalid YAML lyric line end time.");
    }

    const rawWords = value.words;
    if (!Array.isArray(rawWords)) {
      if (rawWords !== undefined) throw new Error("Invalid YAML lyric words.");
      const isEmptyLine = value.text.length === 0;
      return {
        text: isEmptyLine ? EMPTY_LYRIC_LINE : value.text,
        time: isEmptyLine ? null : startMs / 1000,
        ...(endMs !== undefined ? { endTime: endMs / 1000 } : {})
      };
    }
    if (!rawWords.length) throw new Error("Word-synced YAML lines require words.");

    let previousWordTime = startMs;
    const parsedWords = rawWords.map((word) => {
      if (
        !isRecord(word) ||
        typeof word.text !== "string" ||
        typeof word.start_ms !== "number" ||
        !Number.isFinite(word.start_ms) ||
        word.start_ms < previousWordTime ||
        (word.end_ms !== undefined &&
          (typeof word.end_ms !== "number" ||
            !Number.isFinite(word.end_ms) ||
            word.end_ms < word.start_ms))
      ) {
        throw new Error("Invalid YAML lyric word.");
      }

      previousWordTime = word.start_ms;
      return {
        text: word.text,
        startMs: word.start_ms,
        ...(typeof word.end_ms === "number" ? { endMs: word.end_ms } : {})
      };
    });

    if (parsedWords.map((word) => word.text).join("") !== value.text) {
      throw new Error("YAML lyric words must match their line text.");
    }

    const lastWord = parsedWords[parsedWords.length - 1];
    const nextLineStartMs = rawLines.slice(lineIndex + 1).find((nextLine) =>
      isRecord(nextLine) &&
      typeof nextLine.start_ms === "number" &&
      Number.isFinite(nextLine.start_ms) &&
      nextLine.start_ms > lastWord.startMs
    );
    let resolvedEndMs =
      endMs !== undefined && endMs > lastWord.startMs
        ? endMs
        : lastWord.endMs !== undefined && lastWord.endMs > lastWord.startMs
          ? lastWord.endMs
          : isRecord(nextLineStartMs) && typeof nextLineStartMs.start_ms === "number"
            ? nextLineStartMs.start_ms
            : metadataDurationMs;
    const explicitWordEndMs = parsedWords.reduce(
      (latestEnd, word) => Math.max(latestEnd, word.endMs ?? word.startMs),
      0
    );
    if (resolvedEndMs !== undefined) resolvedEndMs = Math.max(resolvedEndMs, explicitWordEndMs);
    if (resolvedEndMs === undefined || resolvedEndMs <= lastWord.startMs) {
      throw new Error("Could not infer the final word's end time.");
    }

    const words: LyricWord[] = parsedWords.map((word, index) => {
      const nextWordStartMs = parsedWords
        .slice(index + 1)
        .find((nextWord) => nextWord.startMs > word.startMs)?.startMs;
      const wordEndMs =
        word.endMs !== undefined && word.endMs > word.startMs
          ? word.endMs
          : nextWordStartMs ?? resolvedEndMs;
      if (wordEndMs <= word.startMs) throw new Error("Invalid YAML lyric word interval.");
      return {
        text: word.text,
        time: word.startMs / 1000,
        endTime: wordEndMs / 1000
      };
    });

    return {
      text: value.text,
      time: startMs / 1000,
      endTime: resolvedEndMs / 1000,
      words
    };
  });
}

function getWordProgress(word: LyricWord, currentTime: number): number {
  const duration = word.endTime - word.time;
  if (duration <= 0) return currentTime < word.time ? 0 : 1;
  return Math.min(1, Math.max(0, (currentTime - word.time) / duration));
}

function getActiveLineIndex(lines: LyricLine[], playbackTime: number): number {
  let activeIndex = -1;
  lines.forEach((line, index) => {
    if (line.time !== null && line.time <= playbackTime) activeIndex = index;
  });
  return activeIndex;
}

function getWordEmphasis(progress: number) {
  const scale = progress <= 0.68
    ? 0.96 + (0.14 * progress) / 0.68
    : 1.1 - (0.1 * (progress - 0.68)) / 0.32;
  const lift = progress <= 0.55
    ? 0.02 - (0.065 * progress) / 0.55
    : -0.045 * (1 - (progress - 0.55) / 0.45);
  const glow = progress <= 0.12
    ? progress / 0.12
    : progress <= 0.6
      ? 1
      : (1 - progress) / 0.4;

  return { scale, lift, glow: Math.max(0, glow) };
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
}

function CoverArt({ track }: PropsWithTrack) {
  return <img className="cover-art" src={track.cover} alt={`${track.album} album cover`} draggable={false} />;
}

type LyricsTextProps = {
  lines: LyricLine[];
  currentTime: number;
  duration: number;
  loading: boolean;
  error: string;
  isPlaying: boolean;
  audioElement: HTMLAudioElement | null;
  compact?: boolean;
  onSeek?: (time: number) => void;
};

function LyricsText({ lines, currentTime, duration, loading, error, isPlaying, audioElement, compact = false, onSeek }: LyricsTextProps) {
  const activeLineRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  const compactScrollWordRef = useRef<HTMLElement | null>(null);
  const hasWordTiming = lines.some((line) => line.words?.length);
  const playbackTime = currentTime;
  const activeIndex = getActiveLineIndex(lines, playbackTime);
  const start = compact && activeIndex >= 0 ? Math.max(0, activeIndex - 1) : 0;
  const visibleLines = compact ? lines.slice(start, start + 3) : lines;

  useEffect(() => {
    if (compact) return;
    const container = scrollRef.current;
    const activeLine = activeLineRef.current;
    if (!container || !activeLine) return;
    const containerRect = container.getBoundingClientRect();
    const lineRect = activeLine.getBoundingClientRect();
    const top = container.scrollTop + lineRect.top - containerRect.top - container.clientHeight / 2 + lineRect.height / 2;
    container.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }, [activeIndex, compact, lines.length]);

  useEffect(() => {
    if (!hasWordTiming) return;
    let frame = 0;
    let lastActiveIndex = -2;
    let lastPlaybackTime = currentTime;

    const updateLineWords = (element: HTMLElement, playbackTime: number) => {
      const lineIndex = Number(element.dataset.lineIndex);
      const line = lines[lineIndex];
      if (!line?.words) return;

      element.querySelectorAll<HTMLElement>(".lyric-word").forEach((wordElement, wordIndex) => {
        const word = line.words?.[wordIndex];
        if (!word) return;
        const state = playbackTime < word.time
          ? "future"
          : playbackTime >= word.endTime
            ? "sung"
            : "active";
        const currentState = ["future", "active", "sung"].find((name) =>
          wordElement.classList.contains(name)
        );
        if (currentState !== state) {
          if (currentState) wordElement.classList.remove(currentState);
          wordElement.classList.add(state);
        }

        const progress = getWordProgress(word, playbackTime);
        const emphasis = getWordEmphasis(progress);
        const properties: Record<string, string> = {
          "--word-progress": `${progress * 116 - 8}%`,
          "--word-scale": emphasis.scale.toFixed(3),
          "--word-offset": `${emphasis.lift.toFixed(4)}em`,
          "--word-glow-blur": `${(8 + emphasis.glow * 14).toFixed(2)}px`,
          "--word-glow-opacity": (emphasis.glow * 0.92).toFixed(3),
          "--word-halo-blur": `${(14 + emphasis.glow * 26).toFixed(2)}px`,
          "--word-halo-share": `${(emphasis.glow * 78).toFixed(2)}%`,
          "--word-halo-scale": (0.82 + emphasis.glow * 0.38).toFixed(3)
        };
        if (state === "sung") properties["--word-progress"] = "108%";
        Object.entries(properties).forEach(([name, value]) => {
          if (wordElement.style.getPropertyValue(name) !== value) {
            wordElement.style.setProperty(name, value);
          }
        });
      });
    };

    const update = () => {
      const playbackTime = isPlaying && audioElement ? audioElement.currentTime : currentTime;
      const nextActiveIndex = getActiveLineIndex(lines, playbackTime);
      const lineElements = linesRef.current?.querySelectorAll<HTMLElement>("[data-line-index]");
      if (lineElements) {
        const refreshAll =
          nextActiveIndex !== lastActiveIndex ||
          playbackTime < lastPlaybackTime ||
          !isPlaying;
        if (refreshAll) {
          lineElements.forEach((element) => updateLineWords(element, playbackTime));
        } else {
          const activeLine = linesRef.current?.querySelector<HTMLElement>(
            `[data-line-index="${nextActiveIndex}"]`
          );
          if (activeLine) updateLineWords(activeLine, playbackTime);
        }
      }

      if (compact && nextActiveIndex >= 0) {
        const activeLine = linesRef.current?.querySelector<HTMLElement>(
          `[data-line-index="${nextActiveIndex}"]`
        );
        const activeWords = activeLine?.querySelectorAll<HTMLElement>(".lyric-word.active");
        const activeWord = activeWords?.[activeWords.length - 1];
        const container = scrollRef.current;
        if (activeWord && activeWord !== compactScrollWordRef.current && container) {
          const containerRect = container.getBoundingClientRect();
          const wordRect = activeWord.getBoundingClientRect();
          const inset = 8;
          if (wordRect.top < containerRect.top + inset || wordRect.bottom > containerRect.bottom - inset) {
            const top =
              container.scrollTop +
              wordRect.top -
              containerRect.top -
              container.clientHeight / 2 +
              wordRect.height / 2;
            container.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
          }
          compactScrollWordRef.current = activeWord;
        }
      }

      lastActiveIndex = nextActiveIndex;
      lastPlaybackTime = playbackTime;
      if (isPlaying && audioElement) frame = window.requestAnimationFrame(update);
    };

    update();
    return () => window.cancelAnimationFrame(frame);
  }, [audioElement, compact, currentTime, hasWordTiming, isPlaying, lines, start]);

  if (loading) return <p className="lyrics-empty">Getting the words...</p>;
  if (error) return <p className="lyrics-empty">{error}</p>;
  if (!lines.length) return <p className="lyrics-empty">Lyrics aren&apos;t here for this one yet.</p>;

  return (
    <div className={`lyrics-scroll${compact ? " compact" : ""}`} ref={scrollRef}>
      <div className="lyrics-lines" ref={linesRef}>
        {visibleLines.map((line, index) => {
          const lineIndex = start + index;
          const lineEnded = line.endTime !== undefined && playbackTime >= line.endTime;
          const isActive = lineIndex === activeIndex && !lineEnded;
          const isPast = lineIndex < activeIndex || (lineIndex === activeIndex && lineEnded);
          const isSeparator = line.text === EMPTY_LYRIC_LINE;
          const lineState = isActive ? " active" : isPast && !isSeparator ? " past" : " future";
          return (
            <button
              type="button"
              className={`lyrics-line${isSeparator ? " separator" : lineState}${!isSeparator && !line.words ? " line-synced" : ""}`}
              key={`${line.time ?? "gap"}-${lineIndex}`}
              data-line-index={lineIndex}
              ref={isActive ? activeLineRef : null}
              aria-current={isActive ? "true" : undefined}
              aria-label={line.time !== null ? `Seek to ${line.text}` : undefined}
              disabled={line.time === null || isSeparator}
              onClick={() => {
                if (line.time !== null) onSeek?.(line.time);
              }}
            >
              <span className="lyric-content">
                {line.words
                  ? line.words.map((word, wordIndex) => (
                    <span className="lyric-word" key={`${word.time}-${wordIndex}`}>
                      {word.text}
                    </span>
                  ))
                  : line.text}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function HomePage() {
  const [currentId, setCurrentId] = useState(tracks[0].id);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(tracks[0].duration);
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(0.75);
  const [isMuted, setIsMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<"off" | "queue" | "track">("off");
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [likedIds, setLikedIds] = useState<string[]>([]);
  const [likesReady, setLikesReady] = useState(false);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [fullDisplay, setFullDisplay] = useState(false);
  const [settings, setSettings] = useState<PlayerSettings>(DEFAULT_SETTINGS);
  const [settingsReady, setSettingsReady] = useState(false);
  const [lyricLines, setLyricLines] = useState<LyricLine[]>([]);
  const [lyricsLoading, setLyricsLoading] = useState(Boolean(tracks[0].lyricsFile));
  const [lyricsError, setLyricsError] = useState("");
  const [notice, setNotice] = useState("");
  const [backgroundAnalyser, setBackgroundAnalyser] = useState<AnalyserNode | null>(null);
  const audioRefs = useRef<[HTMLAudioElement | null, HTMLAudioElement | null]>([null, null]);
  const activeDeckRef = useRef<0 | 1>(0);
  const audioGraphRef = useRef<AudioGraph | null>(null);
  const transitionTimerRef = useRef<number | null>(null);
  const transitionIdRef = useRef(0);
  const transitioningRef = useRef(false);
  const activeTrackIdRef = useRef(tracks[0].id);
  const shuffleRef = useRef(false);
  const shuffleBagRef = useRef<string[]>([]);
  const shuffleHistoryRef = useRef<string[]>([tracks[0].id]);
  const shufflePositionRef = useRef(0);

  const currentTrack = tracks.find((track) => track.id === currentId) ?? tracks[0];
  const visibleTracks = useMemo(() => {
    const term = query.trim().toLowerCase();
    return tracks.filter((track) =>
      (!favoritesOnly || likedIds.includes(track.id)) &&
      (!term || `${track.title} ${track.artist} ${track.album}`.toLowerCase().includes(term))
    );
  }, [favoritesOnly, likedIds, query]);

  const ensureAudioGraph = useCallback(() => {
    if (audioGraphRef.current) return audioGraphRef.current;
    const firstAudio = audioRefs.current[0];
    const secondAudio = audioRefs.current[1];
    if (!firstAudio || !secondAudio || !window.AudioContext) {
      throw new Error("Web Audio is not available in this browser.");
    }

    const context = new window.AudioContext();
    const deckGains: [GainNode, GainNode] = [context.createGain(), context.createGain()];
    const filters: [BiquadFilterNode, BiquadFilterNode, BiquadFilterNode] = [
      context.createBiquadFilter(),
      context.createBiquadFilter(),
      context.createBiquadFilter()
    ];
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;
    const masterGain = context.createGain();
    filters[0].type = "lowshelf";
    filters[0].frequency.value = 180;
    filters[1].type = "peaking";
    filters[1].frequency.value = 1000;
    filters[1].Q.value = 0.8;
    filters[2].type = "highshelf";
    filters[2].frequency.value = 4000;
    filters[0].connect(filters[1]);
    filters[1].connect(filters[2]);
    filters[2].connect(analyser);
    analyser.connect(masterGain);
    masterGain.connect(context.destination);

    [firstAudio, secondAudio].forEach((audio, index) => {
      const source = context.createMediaElementSource(audio);
      source.connect(deckGains[index]);
      deckGains[index].connect(filters[0]);
      deckGains[index].gain.value = index === activeDeckRef.current ? 1 : 0;
      audio.volume = 1;
    });

    const graph = { context, deckGains, masterGain, filters, analyser };
    masterGain.gain.value = isMuted ? 0 : volume;
    applyMusicFilter(graph, settings.musicFilter);
    audioGraphRef.current = graph;
    setBackgroundAnalyser(analyser);
    return graph;
  }, [isMuted, settings.musicFilter, volume]);

  const cancelTransition = useCallback((keepDeck: 0 | 1) => {
    transitionIdRef.current += 1;
    transitioningRef.current = false;
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }

    const graph = audioGraphRef.current;
    const now = graph?.context.currentTime ?? 0;
    audioRefs.current.forEach((audio, index) => {
      if (index !== keepDeck) audio?.pause();
      const gain = graph?.deckGains[index].gain;
      if (gain && graph) {
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(index === keepDeck ? 1 : 0, now);
      }
    });
  }, []);

  const getRelativeTrack = useCallback((direction: 1 | -1) => {
    if (shuffleRef.current) {
      const history = shuffleHistoryRef.current;
      const position = shufflePositionRef.current;
      const historyIndex = direction === 1 ? position + 1 : position - 1;
      if (historyIndex >= 0 && historyIndex < history.length) {
        const historyTrack = tracks.find((track) => track.id === history[historyIndex]);
        if (historyTrack) return historyTrack;
      }

      if (direction === 1) {
        if (shuffleBagRef.current.length === 0) {
          const currentTrackId = activeTrackIdRef.current;
          shuffleHistoryRef.current = [currentTrackId];
          shufflePositionRef.current = 0;
          shuffleBagRef.current = createShuffleBag(currentTrackId);
        }
        const nextShuffleTrackId = shuffleBagRef.current[0];
        const nextShuffleTrack = tracks.find((track) => track.id === nextShuffleTrackId);
        if (nextShuffleTrack) return nextShuffleTrack;
      }
    }
    const index = tracks.findIndex((track) => track.id === activeTrackIdRef.current);
    return tracks[(index + direction + tracks.length) % tracks.length];
  }, []);

  const toggleShuffle = useCallback(() => {
    const enabled = !shuffleRef.current;
    const currentTrackId = activeTrackIdRef.current;
    shuffleRef.current = enabled;
    shuffleHistoryRef.current = [currentTrackId];
    shufflePositionRef.current = 0;
    shuffleBagRef.current = enabled ? createShuffleBag(currentTrackId) : [];
    setShuffle(enabled);
  }, []);

  const commitShuffleTrack = useCallback((trackId: string) => {
    if (!shuffleRef.current) return;
    const history = shuffleHistoryRef.current;
    const existingIndex = history.indexOf(trackId);
    if (existingIndex >= 0) {
      shufflePositionRef.current = existingIndex;
    } else {
      const nextHistory = history.slice(0, shufflePositionRef.current + 1);
      nextHistory.push(trackId);
      shuffleHistoryRef.current = nextHistory;
      shufflePositionRef.current = nextHistory.length - 1;
    }
    shuffleBagRef.current = shuffleBagRef.current.filter((queuedTrackId) => queuedTrackId !== trackId);
  }, []);

  const preloadNextTrack = useCallback((track: Track, deck: 0 | 1) => {
    if (repeatMode === "track") return;
    const audio = audioRefs.current[deck];
    if (!audio || !audio.paused) return;
    const index = tracks.findIndex((item) => item.id === track.id);
    const nextTrack = shuffleRef.current
      ? getRelativeTrack(1)
      : tracks[(index + 1) % tracks.length];
    const requestedSource = new URL(nextTrack.audio, window.location.href).href;
    if (audio.src === requestedSource) return;
    audio.src = nextTrack.audio;
    audio.load();
  }, [getRelativeTrack, repeatMode]);

  useEffect(() => {
    const standbyDeck = activeDeckRef.current === 0 ? 1 : 0;
    preloadNextTrack(currentTrack, standbyDeck);
  }, [currentTrack, preloadNextTrack, repeatMode, shuffle]);

  useEffect(() => {
    const activeAudio = audioRefs.current[0];
    const standbyAudio = audioRefs.current[1];
    if (activeAudio && !activeAudio.src) {
      activeAudio.src = tracks[0].audio;
      activeAudio.load();
    }
    if (standbyAudio && !standbyAudio.src) {
      standbyAudio.src = tracks[1].audio;
      standbyAudio.load();
    }
  }, []);

  const switchToTrack = useCallback(async (track: Track, requestedFadeSeconds: number) => {
    const fromDeck = activeDeckRef.current;
    const toDeck: 0 | 1 = fromDeck === 0 ? 1 : 0;
    const fromAudio = audioRefs.current[fromDeck];
    const toAudio = audioRefs.current[toDeck];
    if (!fromAudio || !toAudio) return;

    const shouldFade = requestedFadeSeconds > 0 && !fromAudio.paused;
    cancelTransition(fromDeck);
    const transitionId = ++transitionIdRef.current;
    transitioningRef.current = true;
    let graph: AudioGraph;
    try {
      graph = ensureAudioGraph();
    } catch {
      if (transitionId === transitionIdRef.current) {
        transitioningRef.current = false;
        setNotice("Audio controls couldn't start in this browser. Try reloading the page.");
      }
      return;
    }
    if (transitionId !== transitionIdRef.current) return;

    toAudio.pause();
    const requestedSource = new URL(track.audio, window.location.href).href;
    if (toAudio.src !== requestedSource) {
      toAudio.src = track.audio;
      toAudio.load();
    }
    const now = graph.context.currentTime;
    graph.deckGains[toDeck].gain.cancelScheduledValues(now);
    graph.deckGains[toDeck].gain.setValueAtTime(0, now);

    try {
      await Promise.all([graph.context.resume(), toAudio.play()]);
    } catch {
      if (transitionId !== transitionIdRef.current) return;
      toAudio.pause();
      transitioningRef.current = false;
      setIsPlaying(!fromAudio.paused);
      setNotice(`Couldn't play ${track.title}. Check its audio file in Supabase Storage.`);
      return;
    }
    if (transitionId !== transitionIdRef.current) {
      return;
    }

    activeDeckRef.current = toDeck;
    activeTrackIdRef.current = track.id;
    commitShuffleTrack(track.id);
    setCurrentId(track.id);
    setCurrentTime(toAudio.currentTime);
    setDuration(Number.isFinite(toAudio.duration) && toAudio.duration > 0 ? toAudio.duration : track.duration);
    setIsPlaying(true);
    setNotice("");

    const availableDuration = Number.isFinite(toAudio.duration) && toAudio.duration > 0
      ? toAudio.duration
      : requestedFadeSeconds;
    const fadeSeconds = shouldFade ? Math.min(requestedFadeSeconds, availableDuration) : 0;
    if (fadeSeconds > 0) {
      const fadeStart = graph.context.currentTime;
      const fadeEnd = fadeStart + fadeSeconds;
      const fromGain = graph.deckGains[fromDeck].gain;
      const toGain = graph.deckGains[toDeck].gain;
      fromGain.cancelScheduledValues(fadeStart);
      fromGain.setValueAtTime(1, fadeStart);
      fromGain.linearRampToValueAtTime(0, fadeEnd);
      toGain.cancelScheduledValues(fadeStart);
      toGain.setValueAtTime(0, fadeStart);
      toGain.linearRampToValueAtTime(1, fadeEnd);
      transitionTimerRef.current = window.setTimeout(() => {
        if (transitionId !== transitionIdRef.current) return;
        fromAudio.pause();
        fromGain.setValueAtTime(0, graph.context.currentTime);
        transitionTimerRef.current = null;
        transitioningRef.current = false;
        preloadNextTrack(track, fromDeck);
      }, fadeSeconds * 1000);
    } else {
      fromAudio.pause();
      graph.deckGains[fromDeck].gain.setValueAtTime(0, graph.context.currentTime);
      graph.deckGains[toDeck].gain.setValueAtTime(1, graph.context.currentTime);
      transitioningRef.current = false;
      preloadNextTrack(track, fromDeck);
    }
  }, [cancelTransition, commitShuffleTrack, ensureAudioGraph, preloadNextTrack]);

  const playTrack = useCallback(async (track: Track) => {
    const activeDeck = activeDeckRef.current;
    const audio = audioRefs.current[activeDeck];
    if (!audio) return;
    const requestedSource = new URL(track.audio, window.location.href).href;
    const isCurrentSource = track.id === currentId && audio.src === requestedSource;

    if (isCurrentSource && !audio.paused) {
      cancelTransition(activeDeck);
      audioRefs.current.forEach((deck) => deck?.pause());
      setIsPlaying(false);
      return;
    }

    if (isCurrentSource) {
      cancelTransition(activeDeck);
      try {
        const graph = ensureAudioGraph();
        await graph.context.resume();
        await audio.play();
        setNotice("");
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
        setNotice(`Couldn't resume ${track.title}. Check its audio file in Supabase Storage.`);
      }
      return;
    }

    const anotherDeckIsPlaying = audioRefs.current.some((deck) => deck !== null && !deck.paused);
    void switchToTrack(track, anotherDeckIsPlaying ? settings.crossfadeSeconds : 0);
  }, [cancelTransition, currentId, ensureAudioGraph, settings.crossfadeSeconds, switchToTrack]);

  const playRelative = useCallback((direction: 1 | -1) => {
    void playTrack(getRelativeTrack(direction));
  }, [getRelativeTrack, playTrack]);

  const handleTimeUpdate = useCallback((deck: number, audio: HTMLAudioElement) => {
    if (deck !== activeDeckRef.current) return;
    setCurrentTime(audio.currentTime);
    const fadeSeconds = settings.crossfadeSeconds;
    if (fadeSeconds === 0 || repeatMode === "track" || audio.paused || transitioningRef.current) return;
    const trackDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
    if (!Number.isFinite(trackDuration) || trackDuration <= 0) return;
    const remaining = trackDuration - audio.currentTime;
    if (remaining > fadeSeconds) return;
    const currentIndex = tracks.findIndex((track) => track.id === currentId);
    if (repeatMode === "off" && !shuffle && currentIndex === tracks.length - 1) return;
    void switchToTrack(getRelativeTrack(1), fadeSeconds);
  }, [currentId, duration, getRelativeTrack, repeatMode, settings.crossfadeSeconds, shuffle, switchToTrack]);

  const handleEnded = useCallback(() => {
    if (transitioningRef.current) return;
    const audio = audioRefs.current[activeDeckRef.current];
    if (repeatMode === "track" && audio) {
      audio.currentTime = 0;
      void audio.play().then(() => setIsPlaying(true)).catch(() => {
        setIsPlaying(false);
        setNotice(`Couldn't replay ${currentTrack.title}. Check its audio file in Supabase Storage.`);
      });
      return;
    }
    const index = tracks.findIndex((track) => track.id === currentId);
    if (repeatMode === "off" && !shuffle && index === tracks.length - 1) {
      setIsPlaying(false);
      setCurrentTime(duration);
      return;
    }
    playRelative(1);
  }, [currentId, currentTrack.title, duration, playRelative, repeatMode, shuffle]);

  const seek = useCallback((value: number) => {
    const audio = audioRefs.current[activeDeckRef.current];
    if (!audio || !Number.isFinite(value)) return;
    const seekDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
    const seekTime = Math.max(0, Math.min(value, seekDuration));
    audio.currentTime = seekTime;
    setCurrentTime(seekTime);
  }, [duration]);

  const handlePrevious = useCallback(() => {
    const audio = audioRefs.current[activeDeckRef.current];
    if (audio && audio.currentTime > 3) {
      seek(0);
      return;
    }
    playRelative(-1);
  }, [playRelative, seek]);

  const handleMediaPlay = useCallback(() => {
    const audio = audioRefs.current[activeDeckRef.current];
    if (audio?.paused) void playTrack(currentTrack);
  }, [currentTrack, playTrack]);

  const handleMediaPause = useCallback(() => {
    const activeDeck = activeDeckRef.current;
    const audio = audioRefs.current[activeDeck];
    if (!transitioningRef.current && (!audio || audio.paused)) return;
    cancelTransition(activeDeck);
    audioRefs.current.forEach((deck) => deck?.pause());
    setIsPlaying(false);
  }, [cancelTransition]);

  const handleMediaStop = useCallback(() => {
    handleMediaPause();
    seek(0);
  }, [handleMediaPause, seek]);

  const openFullDisplay = useCallback(() => {
    setFullDisplay(true);
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      void document.documentElement.requestFullscreen().catch((error: unknown) => {
        console.info("Browser fullscreen is unavailable; using the immersive player view.", error);
      });
    }
  }, []);

  const closeFullDisplay = useCallback(() => {
    setFullDisplay(false);
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch((error: unknown) => {
        console.info("Could not exit browser fullscreen.", error);
      });
    }
  }, []);

  useEffect(() => {
    if (!fullDisplay) return;
    const handleFullscreenChange = () => {
      if (!document.fullscreenElement) setFullDisplay(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, [fullDisplay]);

  useEffect(() => {
    const pageTitle = `${currentTrack.title} - ${currentTrack.artist} | Intentions`;
    document.title = pageTitle;

    if ("mediaSession" in navigator && "MediaMetadata" in window) {
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album,
        artwork: [{ src: currentTrack.cover }]
      });
    }

    return () => {
      if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
    };
  }, [currentTrack]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const mediaSession = navigator.mediaSession;
    const actionHandlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ["play", handleMediaPlay],
      ["pause", handleMediaPause],
      ["stop", handleMediaStop],
      ["previoustrack", handlePrevious],
      ["nexttrack", () => playRelative(1)],
      ["seekbackward", ({ seekOffset }) => {
        const audio = audioRefs.current[activeDeckRef.current];
        if (audio) seek(audio.currentTime - (seekOffset ?? 10));
      }],
      ["seekforward", ({ seekOffset }) => {
        const audio = audioRefs.current[activeDeckRef.current];
        if (audio) seek(audio.currentTime + (seekOffset ?? 10));
      }],
      ["seekto", ({ seekTime }) => {
        if (seekTime !== undefined) seek(seekTime);
      }]
    ];
    const registeredActions: MediaSessionAction[] = [];

    actionHandlers.forEach(([action, handler]) => {
      try {
        mediaSession.setActionHandler(action, handler);
        registeredActions.push(action);
      } catch (error) {
        if (error instanceof TypeError || (error instanceof DOMException && error.name === "NotSupportedError")) {
          console.info(`Media session action "${action}" is not supported in this browser.`);
          return;
        }
        throw error;
      }
    });

    return () => {
      registeredActions.forEach((action) => mediaSession.setActionHandler(action, null));
    };
  }, [handleMediaPause, handleMediaPlay, handleMediaStop, handlePrevious, playRelative, seek]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
  }, [isPlaying]);

  useEffect(() => {
    if (!("mediaSession" in navigator) || typeof navigator.mediaSession.setPositionState !== "function") return;
    const audio = audioRefs.current[activeDeckRef.current];
    const audioDuration = audio?.duration;
    const positionDuration = typeof audioDuration === "number" && Number.isFinite(audioDuration) && audioDuration > 0
      ? audioDuration
      : duration;
    if (!Number.isFinite(positionDuration) || positionDuration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: positionDuration,
        playbackRate: audio?.playbackRate || 1,
        position: Math.max(0, Math.min(currentTime, positionDuration))
      });
    } catch (error) {
      console.warn("Could not update the media session playback position.", error);
    }
  }, [currentTime, duration]);

  const toggleLike = (id: string) => {
    setLikedIds((ids) => ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]);
  };

  useEffect(() => {
    const graph = audioGraphRef.current;
    if (graph) {
      graph.masterGain.gain.setTargetAtTime(isMuted ? 0 : volume, graph.context.currentTime, 0.015);
      return;
    }
    audioRefs.current.forEach((audio) => {
      if (audio) audio.volume = isMuted ? 0 : volume;
    });
  }, [isMuted, volume]);

  useEffect(() => {
    if (audioGraphRef.current) applyMusicFilter(audioGraphRef.current, settings.musicFilter);
  }, [settings.musicFilter]);

  useEffect(() => {
    let loadedSettings = DEFAULT_SETTINGS;
    try {
      const saved = window.localStorage.getItem(PLAYER_SETTINGS_STORAGE_KEY);
      if (saved) {
        try {
          loadedSettings = normalizeSettings(JSON.parse(saved));
          setSettings(loadedSettings);
        } catch {
          setNotice("Saved settings couldn't be read. Using the defaults for now.");
        }
      }
    } catch {
      setNotice("This browser couldn't access saved settings.");
    }
    if (loadedSettings.saveLikedSongs) {
      try {
        const savedLikes = window.localStorage.getItem(PLAYER_LIKED_TRACKS_STORAGE_KEY);
        if (savedLikes) {
          const parsed: unknown = JSON.parse(savedLikes);
          if (!Array.isArray(parsed)) throw new Error("Saved liked tracks are invalid.");
          setLikedIds(parsed.filter((id): id is string =>
            typeof id === "string" && tracks.some((track) => track.id === id)
          ));
        }
      } catch {
        setNotice("Saved likes couldn't be read. Your current session will still work.");
      }
    }
    setSettingsReady(true);
    setLikesReady(true);
  }, []);

  useEffect(() => {
    if (!settingsReady) return;
    try {
      window.localStorage.setItem(PLAYER_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      setNotice("Settings couldn't be saved in this browser.");
    }
  }, [settings, settingsReady]);

  useEffect(() => {
    if (!settingsReady || !likesReady) return;
    try {
      if (settings.saveLikedSongs) {
        window.localStorage.setItem(PLAYER_LIKED_TRACKS_STORAGE_KEY, JSON.stringify(likedIds));
      } else {
        window.localStorage.removeItem(PLAYER_LIKED_TRACKS_STORAGE_KEY);
      }
    } catch {
      setNotice("Liked songs couldn't be saved in this browser.");
    }
  }, [likedIds, likesReady, settings.saveLikedSongs, settingsReady]);

  useEffect(() => {
    if (!currentTrack.lyricsFile) {
      setLyricLines([]);
      setLyricsLoading(false);
      setLyricsError("");
      return;
    }

    const controller = new AbortController();
    setLyricLines([]);
    setLyricsLoading(true);
    setLyricsError("");
    fetch(currentTrack.lyricsFile, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`Lyrics request failed with status ${response.status}`);
        return response.text();
      })
      .then((content) => setLyricLines(
        currentTrack.lyricsFile?.toLowerCase().endsWith(".yaml")
          ? parseYamlLyrics(content)
          : parseLrc(content)
      ))
      .catch(() => {
        if (!controller.signal.aborted) setLyricsError("Couldn't load this song's lyrics file.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLyricsLoading(false);
      });

    return () => controller.abort();
  }, [currentTrack.lyricsFile]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && fullDisplay) {
        closeFullDisplay();
        return;
      }
      if (event.key === "Escape" && (lyricsOpen || settingsOpen)) {
        setLyricsOpen(false);
        setSettingsOpen(false);
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(target?.tagName ?? "")) return;
      const audio = audioRefs.current[activeDeckRef.current];
      if (event.code === "Space") {
        event.preventDefault();
        void playTrack(currentTrack);
      } else if (event.code === "ArrowRight" && audio) {
        seek(Math.min(audio.currentTime + 5, duration));
      } else if (event.code === "ArrowLeft" && audio) {
        seek(Math.max(audio.currentTime - 5, 0));
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closeFullDisplay, currentTrack, duration, fullDisplay, lyricsOpen, playTrack, settingsOpen]);

  const progress = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <main className={`app-shell${fullDisplay ? " full-display-active" : ""}`} style={{ "--accent": currentTrack.color } as React.CSSProperties}>
      <div
        className="album-ambience"
        aria-hidden="true"
      >
        <div className="album-cover-layer" style={{ backgroundImage: `url("${currentTrack.cover}")` }} />
        <AlbumLiquidBackground
          cover={currentTrack.cover}
          analyser={backgroundAnalyser}
          reactToMusic={settings.reactBackgroundToMusic}
        />
        <div className="album-shade" />
      </div>
      {([0, 1] as const).map((deck) => (
        <audio
          key={deck}
          ref={(element) => { audioRefs.current[deck] = element; }}
          crossOrigin="anonymous"
          preload="auto"
          onTimeUpdate={(event) => handleTimeUpdate(deck, event.currentTarget)}
          onLoadedMetadata={(event) => {
            if (activeDeckRef.current !== deck) return;
            const length = event.currentTarget.duration;
            if (Number.isFinite(length) && length > 0) setDuration(length);
          }}
          onPlay={() => {
            if (activeDeckRef.current === deck) setIsPlaying(true);
          }}
          onPause={() => {
            if (activeDeckRef.current === deck) setIsPlaying(false);
          }}
          onEnded={() => {
            if (activeDeckRef.current === deck) handleEnded();
          }}
          onError={() => {
            if (activeDeckRef.current !== deck) return;
            setIsPlaying(false);
            setNotice(`Couldn't load ${currentTrack.title}. Check its audio file in Supabase Storage.`);
          }}
        />
      ))}

      {fullDisplay && (
        <section
          className="immersive-display"
          role="dialog"
          aria-modal="true"
          aria-label="Fullscreen music player"
          style={{ "--accent": currentTrack.color } as React.CSSProperties}
          onDoubleClick={(event) => {
            const target = event.target as HTMLElement;
            if (!target.closest("button, input, .lyrics-scroll")) closeFullDisplay();
          }}
        >
          <div className="immersive-scene" aria-hidden="true">
            <div className="immersive-colorwash" />
          </div>
          <header className="immersive-header">
            <div className="immersive-brand">
              <span className="immersive-brand-mark"><img src="/branding/intentions-icon.png" alt="" /></span>
              <span><strong>intentions</strong><small>FULL APP DISPLAY</small></span>
            </div>
            <button className="immersive-close" onClick={closeFullDisplay} aria-label="Exit fullscreen display" title="Exit fullscreen (Esc)">
              <Minimize2 size={18} /><span>Exit display</span>
            </button>
          </header>

          <div className="immersive-layout">
            <div className="immersive-main">
              <div className={`immersive-art${isPlaying ? " is-playing" : ""}`}>
                <CoverArt track={currentTrack} />
              </div>
              <div className="immersive-track-copy">
                <span className="immersive-eyebrow">{isPlaying ? "NOW PLAYING" : "READY WHEN YOU ARE"}</span>
                <h1 key={currentTrack.id}>{currentTrack.title}</h1>
                <p>{currentTrack.artist}<span> / </span>{currentTrack.album}</p>
              </div>

              <div className="immersive-controls">
                <button className={`small-control${shuffle ? " active" : ""}`} onClick={toggleShuffle} aria-label="Toggle shuffle" aria-pressed={shuffle}><Shuffle size={18} /></button>
                <button className="small-control" onClick={handlePrevious} aria-label="Previous track or restart current track"><SkipBack size={20} fill="currentColor" /></button>
                <button className="big-play" onClick={() => void playTrack(currentTrack)} aria-label={isPlaying ? "Pause" : "Play"}>
                  {isPlaying ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
                </button>
                <button className="small-control" onClick={() => playRelative(1)} aria-label="Next track"><SkipForward size={20} fill="currentColor" /></button>
                <button
                  className={`small-control${repeatMode !== "off" ? " active" : ""}`}
                  onClick={() => setRepeatMode((mode) => mode === "off" ? "queue" : mode === "queue" ? "track" : "off")}
                  aria-label={repeatMode === "off" ? "Enable repeat queue" : repeatMode === "queue" ? "Enable repeat track" : "Disable repeat"}
                  aria-pressed={repeatMode !== "off"}
                >
                  {repeatMode === "track" ? <Repeat1 size={18} /> : <Repeat size={18} />}
                </button>
              </div>

              <div className="immersive-progress">
                <input
                  type="range"
                  min={0}
                  max={duration || 1}
                  step={0.1}
                  value={Math.min(currentTime, duration || 1)}
                  onChange={(event) => seek(Number(event.target.value))}
                  aria-label="Seek through track"
                  style={{ "--range-progress": `${progress}%` } as React.CSSProperties}
                />
                <div><span>{formatTime(currentTime)}</span><span>{formatTime(duration)}</span></div>
              </div>
              <div className="immersive-bottomline">
                <span><AudioLines size={15} /> {isPlaying ? "Sound in motion" : "Your listening space"}</span>
                <button
                  className={`immersive-like${likedIds.includes(currentId) ? " liked" : ""}`}
                  onClick={() => toggleLike(currentId)}
                  aria-label={likedIds.includes(currentId) ? "Unlike track" : "Like track"}
                  aria-pressed={likedIds.includes(currentId)}
                >
                  <Heart size={17} fill={likedIds.includes(currentId) ? "currentColor" : "none"} />
                </button>
              </div>
            </div>

            <aside className="immersive-lyrics">
              <div className="immersive-lyrics-heading">
                <span className="lyrics-label">WORDS FOR THIS MOMENT</span>
                <span>{formatTime(currentTime)} <i /> {formatTime(duration)}</span>
              </div>
              <LyricsText
                lines={lyricLines}
                currentTime={currentTime}
                duration={duration}
                loading={lyricsLoading}
                error={lyricsError}
                isPlaying={isPlaying}
                audioElement={audioRefs.current[activeDeckRef.current]}
                onSeek={seek}
              />
              <div className="immersive-lyrics-footer">{currentTrack.title}<span>{currentTrack.artist}</span></div>
            </aside>
          </div>

          <div className={`immersive-equalizer${isPlaying ? " is-playing" : ""}`} aria-hidden="true">
            {Array.from({ length: 20 }, (_, index) => (
              <i key={index} style={{ "--bar-height": `${7 + ((index * 13) % 25)}px`, "--bar-delay": `${(index % 9) * -0.13}s` } as React.CSSProperties} />
            ))}
          </div>
        </section>
      )}

      <header className="site-header">
        <a className="brand-lockup" href="#" aria-label="Intentions home">
          <span className="brand-mark"><img className="brand-logo" src="/branding/intentions-icon.png" alt="" /></span>
          <span className="brand-copy"><span className="wordmark">intentions</span><span className="brand-tagline">{PLAYER_BRAND_TAGLINE}</span></span>
        </a>
        <div className="header-actions">
          <span className="header-count">{tracks.length} songs</span>
          <button className="display-button" onClick={openFullDisplay} aria-label="Open fullscreen display" title="Open fullscreen display"><Maximize2 size={17} /></button>
          <button className="settings-button" onClick={() => setSettingsOpen(true)} aria-label="Open settings"><Settings2 size={17} /><span>Settings</span></button>
        </div>
      </header>

      <div className="app-content">
        <section className="now-playing-panel" aria-label="Now playing">
          <div className="panel-topline">
            <span className="section-tag">{isPlaying ? "NOW PLAYING" : "READY TO PLAY"}</span>
            <div className="panel-actions">
              <button className={`icon-button panel-like${likedIds.includes(currentId) ? " liked" : ""}`} onClick={() => toggleLike(currentId)} aria-label={likedIds.includes(currentId) ? "Unlike track" : "Like track"} aria-pressed={likedIds.includes(currentId)}>
                <Heart size={19} fill={likedIds.includes(currentId) ? "currentColor" : "none"} />
              </button>
            </div>
          </div>

          <div className="now-playing-main">
            <div className="main-cover"><CoverArt track={currentTrack} /></div>
            <div className="track-details">
              <h1>{currentTrack.title}</h1>
              <dl className="track-metadata">
                <div className="track-meta-artist">
                  <dt>Artist</dt>
                  <dd>{currentTrack.artist}</dd>
                </div>
                <div className="track-meta-facts">
                  <div className="track-meta-album">
                    <dt>Album</dt>
                    <dd title={currentTrack.album}>{currentTrack.album}</dd>
                  </div>
                  <div className="track-meta-year">
                    <dt>Release year</dt>
                    <dd>{currentTrack.year}</dd>
                  </div>
                </div>
              </dl>
            </div>
          </div>

          <div className="main-controls">
            <div className="transport-controls">
              <button className={`small-control${shuffle ? " active" : ""}`} onClick={toggleShuffle} aria-label="Toggle shuffle" aria-pressed={shuffle}><Shuffle size={17} /></button>
              <button className="small-control" onClick={handlePrevious} aria-label="Previous track or restart current track"><SkipBack size={19} fill="currentColor" /></button>
              <button className="big-play" onClick={() => void playTrack(currentTrack)} aria-label={isPlaying ? "Pause" : "Play"}>
                {isPlaying ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" />}
              </button>
              <button className="small-control" onClick={() => playRelative(1)} aria-label="Next track"><SkipForward size={19} fill="currentColor" /></button>
              <button
                className={`small-control${repeatMode !== "off" ? " active" : ""}`}
                onClick={() => setRepeatMode((mode) => mode === "off" ? "queue" : mode === "queue" ? "track" : "off")}
                aria-label={repeatMode === "off" ? "Enable repeat queue" : repeatMode === "queue" ? "Enable repeat track" : "Disable repeat"}
                aria-pressed={repeatMode !== "off"}
                title={repeatMode === "off" ? "Repeat queue" : repeatMode === "queue" ? "Repeat track" : "Turn repeat off"}
              >
                {repeatMode === "track" ? <Repeat1 size={17} /> : <Repeat size={17} />}
              </button>
            </div>

            <div className="progress-area">
              <input type="range" min={0} max={duration || 1} step={0.1} value={Math.min(currentTime, duration || 1)} onChange={(event) => seek(Number(event.target.value))} aria-label="Seek through track" style={{ "--range-progress": `${progress}%` } as React.CSSProperties} />
              <div><span>{formatTime(currentTime)}</span><span>{formatTime(duration)}</span></div>
            </div>

            <div className="volume-control">
              <button className="small-control" onClick={() => setIsMuted((value) => !value)} aria-label={isMuted ? "Unmute" : "Mute"}>
                {isMuted || volume === 0 ? <VolumeX size={17} /> : volume < 0.5 ? <Volume1 size={17} /> : <Volume2 size={17} />}
              </button>
              <input type="range" min={0} max={1} step={0.01} value={isMuted ? 0 : volume} onChange={(event) => { setVolume(Number(event.target.value)); setIsMuted(false); }} aria-label="Volume" style={{ "--range-progress": `${(isMuted ? 0 : volume) * 100}%` } as React.CSSProperties} />
              <span>{isPlaying ? "playing" : "ready"}</span>
            </div>
          </div>

          {!lyricsOpen && (
            <section className="lyrics-inline" aria-label="Current lyrics">
              <div className="lyrics-inline-heading">
                <span className="lyrics-label">LYRICS</span>
                <button className="lyrics-open-button" onClick={() => setLyricsOpen(true)} aria-label="Expand lyrics">
                  <AudioLines size={15} /><span>Expand</span>
                </button>
              </div>
              <LyricsText
                lines={lyricLines}
                currentTime={currentTime}
                duration={duration}
                loading={lyricsLoading}
                error={lyricsError}
                isPlaying={isPlaying}
                audioElement={audioRefs.current[activeDeckRef.current]}
                compact
                onSeek={seek}
              />
              <div className="lyrics-inline-footer">
                <span className="lyrics-inline-track">{currentTrack.title}</span>
              </div>
            </section>
          )}

          {notice && <div className="player-notice" role="status">{notice}<button onClick={() => setNotice("")} aria-label="Dismiss message"><X size={15} /></button></div>}
        </section>

        {lyricsOpen ? (
          <section className="lyrics-panel" id="lyrics-panel" aria-label={`${currentTrack.title} lyrics`}>
            <div className="lyrics-panel-heading">
              <div className="lyrics-heading-copy">
                <span className="lyrics-label">WORDS FOR THIS MOMENT</span>
                <h2>Lyrics</h2>
                <p>{currentTrack.title}<span>·</span>{currentTrack.artist}</p>
              </div>
              <button className="close-lyrics-button" onClick={() => setLyricsOpen(false)} aria-label="Close lyrics and return to playlist">
                <X size={17} /><span>Close</span>
              </button>
            </div>
            <div className="lyrics-progress" aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>
            <LyricsText
              lines={lyricLines}
              currentTime={currentTime}
              duration={duration}
              loading={lyricsLoading}
              error={lyricsError}
              isPlaying={isPlaying}
              audioElement={audioRefs.current[activeDeckRef.current]}
              onSeek={seek}
            />
            <div className="lyrics-panel-footer">
              <span>{formatTime(currentTime)} / {formatTime(duration)}</span>
              <span>{isPlaying ? "following along" : "ready when you are"}</span>
            </div>
          </section>
        ) : (
          <section className="library-panel" aria-label="Song library">
          <div className="library-heading">
            <div><p className="section-tag">YOUR MUSIC</p><h2>The playlist</h2><span>{visibleTracks.length} songs</span></div>
            <button className={`liked-filter${favoritesOnly ? " selected" : ""}`} onClick={() => setFavoritesOnly((value) => !value)} aria-pressed={favoritesOnly}>
              <Heart size={16} fill={favoritesOnly ? "currentColor" : "none"} /><span>Liked</span>
            </button>
          </div>

          <label className="search-field"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find that song..." aria-label="Search tracks" />{query && <button onClick={() => setQuery("")} aria-label="Clear search"><X size={15} /></button>}</label>

          <div className="track-list-heading" aria-hidden="true">
            <span />
            <span />
            <span>Title / Artist</span>
            <span>Duration</span>
            <span />
          </div>
          <div className="track-list">
            {visibleTracks.length ? visibleTracks.map((track) => {
              const active = track.id === currentId;
              const liked = likedIds.includes(track.id);
              return (
                <article className={`track-row${active ? " active" : ""}`} key={track.id}>
                  <button className="track-play" onClick={() => void playTrack(track)} aria-label={active && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}>
                    {active && isPlaying ? <span className="mini-bars"><i /><i /><i /></span> : <Play size={15} fill="currentColor" />}
                  </button>
                  <CoverArt track={track} />
                  <button className="track-main" onClick={() => void playTrack(track)}>
                    <strong>{track.title}</strong><span>{track.artist}</span>
                  </button>
                  <span className="track-duration" aria-label={`Duration ${formatTime(track.duration)}`} title="Track duration">{formatTime(track.duration)}</span>
                  <button className={`track-like${liked ? " liked" : ""}`} onClick={() => toggleLike(track.id)} aria-label={liked ? `Unlike ${track.title}` : `Like ${track.title}`} aria-pressed={liked}>
                    <Heart size={16} fill={liked ? "currentColor" : "none"} />
                  </button>
                </article>
              );
            }) : <div className="empty-list">{favoritesOnly ? "No liked songs yet." : "Nothing found, try another search."}</div>}
          </div>
          </section>
        )}
      </div>

      <footer className="site-footer">
        <span className="footer-brand">intentions</span>
        <span className="footer-note">{PLAYER_FOOTER_NOTE}</span>
      </footer>

      {settingsOpen && (
        <div className="settings-overlay" onClick={(event) => { if (event.target === event.currentTarget) setSettingsOpen(false); }}>
          <section className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
            <div className="settings-heading">
              <div><span className="lyrics-label">YOUR PLAYER</span><h2 id="settings-title">Settings</h2><p>Small things, saved on this device.</p></div>
              <button className="icon-button close-modal" onClick={() => setSettingsOpen(false)} aria-label="Close settings"><X size={20} /></button>
            </div>
            <div className="settings-list">
              <div className="setting-item">
                <div><strong>Remember liked songs</strong><p>Keep your liked tracks saved in this browser.</p></div>
                <button className={`setting-switch${settings.saveLikedSongs ? " on" : ""}`} role="switch" aria-checked={settings.saveLikedSongs} aria-label="Remember liked songs" onClick={() => setSettings((value) => ({ ...value, saveLikedSongs: !value.saveLikedSongs }))}><span /></button>
              </div>
              <div className="setting-item">
                <div><strong>React background to music</strong><p>Let the album liquid move with the sound.</p></div>
                <button
                  className={`setting-switch${settings.reactBackgroundToMusic ? " on" : ""}`}
                  role="switch"
                  aria-checked={settings.reactBackgroundToMusic}
                  aria-label="React background to music"
                  onClick={() => setSettings((value) => ({ ...value, reactBackgroundToMusic: !value.reactBackgroundToMusic }))}
                ><span /></button>
              </div>
              <div className="setting-item setting-item-select">
                <div><strong>Crossfade</strong><p>Blend into the next song before this one ends.</p></div>
                <select
                  className="setting-select"
                  aria-label="Crossfade duration"
                  value={settings.crossfadeSeconds}
                  onChange={(event) => {
                    const seconds = CROSSFADE_SECONDS.find((option) => option === Number(event.target.value));
                    if (seconds !== undefined) setSettings((value) => ({ ...value, crossfadeSeconds: seconds }));
                  }}
                >
                  {CROSSFADE_SECONDS.map((seconds) => (
                    <option key={seconds} value={seconds}>{seconds === 0 ? "Off" : `${seconds} sec`}</option>
                  ))}
                </select>
              </div>
              <div className="setting-item setting-item-select">
                <div><strong>Music filter</strong><p>Shape the sound with a quick EQ preset.</p></div>
                <select
                  className="setting-select"
                  aria-label="Music filter"
                  value={settings.musicFilter}
                  onChange={(event) => {
                    const filter = event.target.value;
                    if (isMusicFilter(filter)) {
                      setSettings((value) => ({ ...value, musicFilter: filter }));
                    }
                  }}
                >
                  {Object.entries(MUSIC_FILTERS).map(([filter, preset]) => (
                    <option key={filter} value={filter}>{preset.label}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="settings-footer"><span>Saved automatically</span></div>
          </section>
        </div>
      )}
    </main>
  );
}
