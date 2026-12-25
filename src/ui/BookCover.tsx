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
  bottom?: boolean;
  imageTestID?: string;
}) {
  const radius = () => props.radius ?? 2;
  const fit = () => {
    const ratio = 3 / 4;
    const width = Math.min(props.width, props.height * ratio);
    return { width, height: width / ratio };
  };

  return (
    <View
      class={`items-center ${props.bottom ? "justify-end" : "justify-center"}`}
      style={{ width: props.width, height: props.height }}
    >
      <If
        when={props.src}
        else={
          <View
            class="items-center justify-center overflow-hidden"
            style={{
              width: fit().width,
              height: fit().height,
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
