import { afterEach, describe, expect, it, vi } from "vitest";
import { extractInboundInstagramComments } from "./instagram";

describe("extractInboundInstagramComments", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("parses Facebook Login comments webhook and skips own account", () => {
    vi.stubEnv("INSTAGRAM_BUSINESS_ACCOUNT_ID", "17841400000000000");
    vi.stubEnv("INSTAGRAM_PAGE_ID", "9876543210");

    const items = extractInboundInstagramComments({
      object: "instagram",
      entry: [
        {
          id: "17841400000000000",
          changes: [
            {
              field: "comments",
              value: {
                from: { id: "111222333", username: "buyer_one" },
                id: "17890000000000001",
                text: "Сколько стоит курс?",
                media: { id: "17900000000000001", media_product_type: "FEED" },
              },
            },
            {
              field: "comments",
              value: {
                from: { id: "17841400000000000", username: "our_page" },
                id: "17890000000000002",
                text: "наш ответ",
                media: { id: "17900000000000001" },
              },
            },
            {
              field: "live_comments",
              value: {
                from: { id: "444555666", username: "live_fan" },
                comment_id: "17890000000000003",
                text: "привет из эфира",
                media: { id: "17900000000000002" },
              },
            },
          ],
        },
      ],
    });

    expect(items).toEqual([
      {
        commentId: "17890000000000001",
        senderId: "111222333",
        username: "buyer_one",
        text: "Сколько стоит курс?",
        mediaId: "17900000000000001",
        parentId: undefined,
        live: false,
      },
      {
        commentId: "17890000000000003",
        senderId: "444555666",
        username: "live_fan",
        text: "привет из эфира",
        mediaId: "17900000000000002",
        parentId: undefined,
        live: true,
      },
    ]);
  });

  it("parses flattened Instagram Login comment shape", () => {
    const items = extractInboundInstagramComments({
      object: "instagram",
      entry: [
        {
          id: "17841400000000000",
          field: "comments",
          value: {
            id: "17890000000000099",
            from: { id: "999", username: "flat_user" },
            text: "ок",
            parent_id: "17890000000000001",
            media: { id: "17911" },
          },
        },
      ],
    });

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      commentId: "17890000000000099",
      senderId: "999",
      username: "flat_user",
      text: "ок",
      mediaId: "17911",
      parentId: "17890000000000001",
      live: false,
    });
  });

  it("ignores messaging-only payloads", () => {
    expect(
      extractInboundInstagramComments({
        object: "instagram",
        entry: [{ messaging: [{ sender: { id: "1" }, message: { text: "hi" } }] }],
      })
    ).toEqual([]);
  });

  it("accepts numeric ids (safe integers) and dedupes flattened+changes duplicates", () => {
    // IG ids are usually JSON strings; numeric coercion is only safe within
    // Number.MAX_SAFE_INTEGER (Meta docs: "numeric string").
    vi.stubEnv("INSTAGRAM_BUSINESS_ACCOUNT_ID", "9001");

    const items = extractInboundInstagramComments({
      object: "instagram",
      entry: [
        {
          id: 9001,
          field: "comments",
          value: {
            id: 70001,
            from: { id: 555666777, username: "num_user" },
            text: "цена?",
            media: { id: 80001 },
          },
          changes: [
            {
              field: "comments",
              value: {
                id: "70001",
                from: { id: "555666777", username: "num_user" },
                text: "цена?",
                media: { id: "80001" },
              },
            },
          ],
        },
      ],
    });

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      commentId: "70001",
      senderId: "555666777",
      username: "num_user",
      text: "цена?",
      mediaId: "80001",
    });
  });

  it("skips comments for a different Instagram account entry.id", () => {
    vi.stubEnv("INSTAGRAM_BUSINESS_ACCOUNT_ID", "17841400000000000");

    expect(
      extractInboundInstagramComments({
        object: "instagram",
        entry: [
          {
            id: "99999999999999999",
            changes: [
              {
                field: "comments",
                value: {
                  id: "1",
                  from: { id: "2", username: "x" },
                  text: "hi",
                },
              },
            ],
          },
        ],
      })
    ).toEqual([]);
  });
});
