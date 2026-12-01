import { codec } from "@timber-js/app/codec";
import { defineSchema } from "@timber-js/app/params";
import { subjectRefCodec, workstreamIdCodec } from "#src/server/subject-ref.ts";

export default defineSchema({
  segmentParams: {
    "[owner]": codec.string,
    "[repo]": codec.string,
    "[ref]": subjectRefCodec,
    "[...id]": workstreamIdCodec,
  },
});
