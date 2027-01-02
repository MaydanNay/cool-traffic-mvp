import { describe, expect, it } from "vitest";
import { adClickPatch } from "./crm-service";

const first = { adId: "ad-1", campaignId: "c-1", ctwaClid: "clid-1" };

describe("adClickPatch", () => {
  it("replaces the whole mark when the client clicks another ad", () => {
    expect(adClickPatch(first, { adId: "ad-2" })).toEqual({
      newClick: true,
      data: { adId: "ad-2", campaignId: null, ctwaClid: null },
    });
  });

  it("keeps the campaign when the click id arrives for the same ad", () => {
    expect(adClickPatch({ ...first, ctwaClid: null }, { adId: "ad-1", ctwaClid: "clid-2" }).data).toEqual({
      adId: "ad-1",
      campaignId: "c-1",
      ctwaClid: "clid-2",
    });
  });

  it("never mixes ids from different clicks", () => {
    const onlyAd = { adId: "ad-1", campaignId: "c-1", ctwaClid: null };
    expect(adClickPatch(onlyAd, { ctwaClid: "clid-2" }).data).toEqual({
      adId: null,
      campaignId: null,
      ctwaClid: "clid-2",
    });
    const onlyClid = { adId: null, campaignId: null, ctwaClid: "clid-1" };
    expect(adClickPatch(onlyClid, { adId: "ad-2" }).data).toEqual({ adId: "ad-2", campaignId: null, ctwaClid: null });
  });

  it("writes nothing for a message without an ad or a repeat of the same click", () => {
    expect(adClickPatch(first, {})).toEqual({ newClick: false, data: {} });
    expect(adClickPatch(first, { adId: "ad-1" })).toEqual({ newClick: false, data: {} });
    expect(adClickPatch(first, { ctwaClid: "clid-1" })).toEqual({ newClick: false, data: {} });
  });

  it("marks the first ad touch of an organic client", () => {
    const organic = { adId: null, campaignId: null, ctwaClid: null };
    expect(adClickPatch(organic, { ctwaClid: "clid-1" }).newClick).toBe(true);
  });
});
