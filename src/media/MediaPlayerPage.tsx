import type { EngineBook, EngineChapter } from "../legado/types";
import { AudioPlayerPage } from "./AudioPlayerPage";
import { VideoPlayerPage } from "./VideoPlayerPage";

export function MediaPlayerPage(props: {
  sourceId: string;
  sourceName: string;
  sourceType: number;
  book: EngineBook;
  chapters: EngineChapter[];
  index: number;
  onBack: () => void;
  backLabel?: string;
}) {
  if (props.sourceType === 1) return <AudioPlayerPage {...props} />;
  return <VideoPlayerPage {...props} />;
}
