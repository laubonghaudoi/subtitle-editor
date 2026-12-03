"use client";

import { useSubtitles, useSubtitleTimings } from "@/context/subtitle-context";
import {
  detectBrowserMediaSupport,
  type BrowserMediaSupport,
  type MediaFormatSupport,
} from "@/lib/media-support";
import { subtitlesToVttString } from "@/lib/format";
import { warnDev } from "@/lib/log";
import {
  CUE_PREVIEW_SEEK_OFFSET_SECONDS,
  type CueDirection,
  getAdjacentCue,
  getCuePreviewSeekTime,
} from "@/lib/subtitle-playback";
import { shouldIgnorePauseWhileHidden } from "@/hooks/use-visibility-playback";
import { useTranslations } from "next-intl";
import {
  Fragment,
  type ForwardedRef,
  type SyntheticEvent,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export interface VideoPlayerProps {
  mediaFile: File | null;
  setMediaFile: (file: File | null) => void;
  setMediaFileName: (name: string) => void;
  onProgress: (time: number) => void;
  onPlayPause: (playing: boolean) => void;
  onDuration: (duration: number) => void;
  seekTime: number;
  isPlaying: boolean;
  playbackRate: number;
  playInBackground: boolean;
  showSubtitlePreview: boolean;
}

export interface VideoPlayerHandle {
  resumePlayback: () => void;
  playAdjacentCue: (direction: CueDirection) => boolean;
}

const VideoPlayer = forwardRef(function VideoPlayer(
  {
    mediaFile,
    setMediaFile,
    setMediaFileName,
    onProgress,
    onPlayPause,
    onDuration,
    seekTime,
    isPlaying,
    playbackRate,
    playInBackground,
    showSubtitlePreview,
  }: VideoPlayerProps,
  ref: ForwardedRef<VideoPlayerHandle>,
) {
  const t = useTranslations();
  const subtitles = useSubtitles();
  const { list: subtitleTimings } = useSubtitleTimings();

  const [mediaUrl, setMediaUrl] = useState<string>("");
  const [vttUrl, setVttUrl] = useState<string | null>(null);
  const [browserMediaSupport, setBrowserMediaSupport] =
    useState<BrowserMediaSupport | null>(null);
  const playerRef = useRef<HTMLVideoElement | null>(null);
  const subtitleTrackRef = useRef<HTMLTrackElement | null>(null);
  const vttObjectUrlRef = useRef<string | null>(null);
  const timeToRestore = useRef<number | null>(null); // Ref to store time before remount

  const setVideoRef = useCallback((element: HTMLVideoElement | null) => {
    playerRef.current = element;
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }

    const audio = document.createElement("audio");
    const video = document.createElement("video");

    setBrowserMediaSupport(
      detectBrowserMediaSupport(
        audio.canPlayType.bind(audio),
        video.canPlayType.bind(video),
      ),
    );
  }, []);

  const resumePlayback = useCallback(() => {
    const playerInstance = playerRef.current;
    if (!playerInstance) return;

    try {
      const playPromise = playerInstance.play?.();
      if (
        playPromise &&
        typeof (playPromise as Promise<void>).catch === "function"
      ) {
        (playPromise as Promise<void>).catch((error) => {
          if (
            error &&
            typeof error === "object" &&
            "name" in error &&
            (error as { name?: string }).name === "AbortError"
          ) {
            return;
          }
          warnDev("Failed to resume media playback:", error);
        });
      }
    } catch (error) {
      warnDev("Failed to resume media playback:", error);
    }
  }, []);

  useImperativeHandle(ref, () => ({
    resumePlayback,
    playAdjacentCue(direction) {
      const player = playerRef.current;
      if (!player || player.readyState < HTMLMediaElement.HAVE_METADATA) {
        return false;
      }

      const cue = getAdjacentCue(
        subtitleTimings,
        player.currentTime,
        direction,
      );
      if (!cue || cue.start >= player.duration) return false;

      const time = getCuePreviewSeekTime(cue.start, cue.end);
      player.currentTime = time;
      onProgress(time);
      resumePlayback();
      return true;
    },
  }));

  useEffect(() => {
    if (playerRef.current && typeof seekTime === "number") {
      const player = playerRef.current;
      const currentTime = player.currentTime ?? 0;
      const seekDelta = Math.abs(currentTime - seekTime);
      if (
        seekDelta > 0.5 ||
        (seekDelta > 0 && seekDelta <= CUE_PREVIEW_SEEK_OFFSET_SECONDS * 2)
      ) {
        player.currentTime = seekTime;
        timeToRestore.current = seekTime;
      }
    }
  }, [seekTime]);

  useEffect(() => {
    const node = playerRef.current;
    if (!node) return;
    if (isPlaying) {
      const playPromise = node.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {});
      }
    } else {
      node.pause();
    }
  }, [isPlaying]);

  useEffect(() => {
    if (playerRef.current) {
      playerRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  useEffect(() => {
    const track = subtitleTrackRef.current?.track;
    if (track) {
      track.mode = showSubtitlePreview ? "showing" : "disabled";
    }
  }, [showSubtitlePreview, vttUrl]);

  useEffect(() => {
    if (!mediaFile) {
      setMediaUrl("");
      return;
    }
    const url = URL.createObjectURL(mediaFile);
    setMediaUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [mediaFile]);

  useEffect(() => {
    if (!mediaUrl) {
      setVttUrl(null);
      if (vttObjectUrlRef.current) {
        URL.revokeObjectURL(vttObjectUrlRef.current);
        vttObjectUrlRef.current = null;
      }
      return;
    }

    const vttString = subtitlesToVttString(subtitles);
    const blob = new Blob([vttString], { type: "text/vtt" });
    const objectUrl = URL.createObjectURL(blob);

    if (playerRef.current) {
      timeToRestore.current = playerRef.current.currentTime ?? null;
    }

    if (vttObjectUrlRef.current) {
      URL.revokeObjectURL(vttObjectUrlRef.current);
    }

    vttObjectUrlRef.current = objectUrl;
    setVttUrl(objectUrl);

    return () => {
      URL.revokeObjectURL(objectUrl);
      if (vttObjectUrlRef.current === objectUrl) {
        vttObjectUrlRef.current = null;
      }
    };
  }, [subtitles, mediaUrl]);

  const handleLoadedMetadata = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      playerRef.current = event.currentTarget;
      if (timeToRestore.current !== null) {
        event.currentTarget.currentTime = timeToRestore.current;
        timeToRestore.current = null;
      }
      if (Number.isFinite(event.currentTarget.duration)) {
        onDuration(event.currentTarget.duration);
      }
    },
    [onDuration],
  );

  const renderSupportedFormats = useCallback(
    (formats: MediaFormatSupport[]) => {
      if (formats.length === 0) {
        return (
          <span className="text-muted-foreground">
            {t("videoPlayer.supportedFormatsNone")}
          </span>
        );
      }

      return formats.map((format, index) => (
        <Fragment key={format.label}>
          {index > 0 ? ", " : null}
          <code>{format.label}</code>
          {format.support === "maybe" ? (
            <span className="text-muted-foreground">
              {" "}
              ({t("videoPlayer.supportedFormatsMaybe")})
            </span>
          ) : null}
        </Fragment>
      ));
    },
    [t],
  );

  if (!mediaUrl) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
        <Label className="cursor-pointer text-xl hover:text-accent-ink underline">
          {t("videoPlayer.loadFile")}
          <Input
            className="hidden"
            type="file"
            accept="audio/*,video/*"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setMediaFile(file);
              setMediaFileName(file.name);
            }}
          />
        </Label>
        <div className="my-4 px-8 space-y-1 text-base">
          <p className="font-medium">{t("videoPlayer.supportedFormats")}</p>
          {browserMediaSupport ? (
            <>
              <p>
                <span className="font-semibold">
                  {t("videoPlayer.supportedFormatsAudio")}:
                </span>{" "}
                {renderSupportedFormats(browserMediaSupport.audio)}
              </p>
              <p>
                <span className="font-semibold">
                  {t("videoPlayer.supportedFormatsVideo")}:
                </span>{" "}
                {renderSupportedFormats(browserMediaSupport.video)}
              </p>
            </>
          ) : (
            <p className="text-muted-foreground">
              {t("videoPlayer.supportedFormatsChecking")}
            </p>
          )}
          <p className="text-muted-foreground whitespace-pre-line">
            {t("videoPlayer.supportedFormatsNote")}
          </p>
          <p className="text-muted-foreground">
            {t("videoPlayer.supportedFormatsUnsupported")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-full flex items-center justify-center bg-black overflow-hidden">
      <video
        key={mediaUrl}
        ref={setVideoRef}
        src={mediaUrl}
        className="w-full h-full object-contain"
        playsInline
        preload="metadata"
        controls={false}
        controlsList="nodownload"
        onTimeUpdate={(event) => {
          const player = event.currentTarget;
          if (!player.seeking) {
            onProgress(player.currentTime);
          }
        }}
        onSeeked={(event) => {
          onProgress(event.currentTarget.currentTime);
        }}
        onPlay={() => onPlayPause(true)}
        onPause={() => {
          if (shouldIgnorePauseWhileHidden(playInBackground)) {
            return;
          }
          onPlayPause(false);
        }}
        onLoadedMetadata={handleLoadedMetadata}
        onLoadedData={handleLoadedMetadata}
        onDurationChange={(event) => onDuration(event.currentTarget.duration)}
      >
        {vttUrl ? (
          <track
            ref={subtitleTrackRef}
            key={vttUrl}
            kind="subtitles"
            src={vttUrl}
            label={t("videoPlayer.subtitles")}
            srcLang="unknown"
            default={showSubtitlePreview}
          />
        ) : null}
      </video>
    </div>
  );
});

VideoPlayer.displayName = "VideoPlayer";

export default VideoPlayer;
