// One book cover: a transparent slot of the layout skeleton, with the actual
// cover fitted inside it. The cover image keeps its own aspect ratio and owns
// the radius and shadow; a book without a cover gets a generated cover that
// fills the slot.

import { Image, Text, View } from "nsh";
import { COVER_SHADOW, COVER_TITLE_COLOR, coverColor } from "../theme";

export function BookCover(props: {
  title: string;
  src?: string;
  width: number;
  height: number;
  titleSize: number;
  pad: number;
  radius?: number;
  imageTestID?: string;
}) {
  const radius = () => props.radius ?? 8;

  return (
    <View
      class="items-center justify-end"
      style={{ width: props.width, height: props.height }}
    >
      <If
        when={props.src}
        else={
          <View
            class="items-center justify-center overflow-hidden"
            style={{
              width: props.width,
              height: props.height,
              padding: props.pad,
              borderRadius: radius(),
              backgroundColor: coverColor(props.title),
              boxShadow: COVER_SHADOW,
            }}
          >
            <Text
              style={{
                width: "100%",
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
        }
      >
        {(src) => (
          <View class="overflow-hidden" style={{ borderRadius: radius(), boxShadow: COVER_SHADOW }}>
            <Image
              testID={props.imageTestID}
              src={src()}
              fadeDuration={0}
              style={{
                maxWidth: props.width,
                maxHeight: props.height,
                objectFit: "contain",
              }}
            />
          </View>
        )}
      </If>
    </View>
  );
}
