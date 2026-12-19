// The generated cover shown when a book has no cover image: the title sits
// centered on a spine color derived from it.

import { Text, View } from "nsh";
import { COVER_TITLE_COLOR } from "../theme";

export function CoverFallback(props: { title: string; titleSize: number; pad: number }) {
  return (
    <View class="items-center justify-center" style={{ width: "100%", height: "100%", padding: props.pad }}>
      <Text
        style={{
          fontSize: props.titleSize,
          lineHeight: Math.round(props.titleSize * 1.25),
          fontWeight: "600",
          color: COVER_TITLE_COLOR,
          textAlign: "center",
          numberOfLines: 3,
        }}
      >
        {props.title}
      </Text>
    </View>
  );
}
