import { FONTS, type Brand } from './brand.ts';
import { templates } from './templates.ts';

const cell = (value: string) => value.replace(/[\r\n|]+/g, ' ').trim();

/** The API as Markdown, written so it can be pasted into an AI assistant as is. It never contains a key. */
export function apiDocs({ base, brands }: { base: string; brands: Brand[] }) {
  const fallback = brands.find((brand) => brand.is_default)!;
  return `# Thumbnail API

REST service that generates 1200×630 thumbnail images (Open Graph size) from a title. The picture is an AI illustration or an image you send; text, colors, fonts, and logo follow the brand.

## Instructions for the AI building the integration

- Use only the endpoints and fields in this document. Unknown fields are rejected with \`422\`.
- Store the API key in an environment variable or the platform's credential store, for example \`THUMBNAIL_API_KEY\`. Never write it to code, logs, or a repository, and never ask the user to paste it into the chat.
- Call the API from a server, not from a browser. The API sends no CORS headers, and visitors would see the key.
- Image URLs in responses are relative paths and require the key. Download the file, then store or upload it to the target system. Do not use the URL directly in \`<img>\`.
- Generating an image usually takes about 10 seconds, sometimes much longer. Use a 120-second timeout and avoid running many requests at once.
- \`POST\` is not idempotent: every successful call creates new data. Store the thumbnail \`id\`. After a timeout or \`5xx\`, check \`GET /api/thumbnails\` before retrying.

## Basics

- Base URL: \`${base}\`
- Authentication: \`Authorization: Bearer <API_KEY>\` header on every \`/api/*\` path
- Request body: JSON with \`Content-Type: application/json\`. The two endpoints that take an \`image\` also accept \`multipart/form-data\`
- Success response: \`{"data": ...}\`. Error response: \`{"error": "message"}\` with a matching HTTP status. The image endpoints return a file, not JSON.

## Main flow

1. \`POST /api/thumbnails\` creates a thumbnail with version 1.
2. Take the last entry of \`data.versions\`, then download \`images.jpeg\`, \`images.png\`, or \`images.webp\`.
3. To revise, call \`POST /api/thumbnails/{id}/versions\` with a comment, then download the latest version. Earlier versions are kept.
4. Upload the file to the target system.

\`\`\`bash
curl -X POST ${base}/api/thumbnails \\
  -H "Authorization: Bearer $THUMBNAIL_API_KEY" -H "Content-Type: application/json" \\
  -d '{"title":"Self-Hosted Backups Without the Hassle","summary":"How to automate backups at home","category":"Tutorial","brand":"${fallback.id}"}'

curl "${base}/api/thumbnails/1/versions/1/image?format=jpeg" -H "Authorization: Bearer $THUMBNAIL_API_KEY" -o thumbnail.jpg
\`\`\`

\`\`\`js
const BASE = '${base}';
const headers = { Authorization: \`Bearer \${process.env.THUMBNAIL_API_KEY}\` };

async function createThumbnail(input) {
  const response = await fetch(\`\${BASE}/api/thumbnails\`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(input), signal: AbortSignal.timeout(120_000),
  });
  const { data, error } = await response.json().catch(() => ({}));
  if (!response.ok || !data) throw new Error(error ?? \`HTTP \${response.status}\`);
  const image = await fetch(BASE + data.versions.at(-1).images.jpeg, { headers });
  if (!image.ok) throw new Error(\`Image download failed: HTTP \${image.status}\`);
  return { id: data.id, file: Buffer.from(await image.arrayBuffer()) };
}
\`\`\`

## Sending your own image

\`POST /api/thumbnails\` and \`POST /api/thumbnails/{id}/versions\` take an optional \`image\`: PNG, JPEG, or WebP, up to 10 MB, at least 300×300 pixels. It replaces the AI illustration, so no AI quota is used and Cloudflare does not need to be configured. Send it in one of two ways:

- **File attachment** (\`multipart/form-data\`): the other fields are form fields. Repeat \`tags\` or separate them with commas; a one-off \`brand\` object is sent as a JSON string.
- **Base64 in JSON**: \`"image": "data:image/png;base64,..."\` or only the base64 text. Image URLs are not accepted; download the file first.

\`\`\`bash
curl -X POST ${base}/api/thumbnails -H "Authorization: Bearer $THUMBNAIL_API_KEY" \\
  -F title="Self-Hosted Backups Without the Hassle" -F template=window -F image=@screenshot.png
\`\`\`

The image is cropped to fill the space in the template, around its most striking part; \`window\` keeps the top, for screenshots. Text-only templates refuse an image with \`422\`. Later versions keep the image, also with another template.

## Endpoints

### POST /api/thumbnails

Creates a thumbnail. Returns \`201\` with the thumbnail object.

| Field | Type | Description |
|---|---|---|
| \`title\` | string, max 200 | Required. Shown on the image |
| \`summary\` | string, max 1000 | Optional. Helps the AI choose the illustration |
| \`category\` | string, max 40 | Optional, default \`Blog\`. Shown in small text on some templates |
| \`tags\` | string[], max 30, each max 60 | Optional. Helps the AI choose the illustration |
| \`template\` | string | Optional. Template ID, defaults to the brand's template |
| \`image\` | file or base64 string | Optional. Your own image instead of an AI illustration, see "Sending your own image" |
| \`brand\` | string or object | Optional. Brand ID, or a one-off brand object such as \`{"name":"Example","accent":"#0f9d58"}\`. Default \`${fallback.id}\` |

Example response:

\`\`\`json
{
  "data": {
    "id": 1, "title": "Self-Hosted Backups Without the Hassle", "summary": "How to automate backups at home",
    "category": "Tutorial", "tags": [], "created_at": "2026-01-31T08:00:00.000Z",
    "brand": { "id": "${fallback.id}", "name": ${JSON.stringify(fallback.name)} },
    "versions": [{
      "version": 1, "template": "split", "headline": "Self-Hosted Backups Without the Hassle", "scene": "A small server next to a vault.",
      "comment": null, "from_version": null, "image_source": "ai", "created_at": "2026-01-31T08:00:08.000Z",
      "image_url": "/api/thumbnails/1/versions/1/image",
      "images": {
        "webp": "/api/thumbnails/1/versions/1/image?format=webp",
        "png": "/api/thumbnails/1/versions/1/image?format=png",
        "jpeg": "/api/thumbnails/1/versions/1/image?format=jpeg"
      }
    }]
  }
}
\`\`\`

\`image_source\` is \`ai\`, \`upload\`, or \`null\` when there is no picture.

### POST /api/thumbnails/{id}/versions

Creates a new version. Provide at least one of \`comment\`, \`headline\`, \`template\`, \`image\`, or \`generate\`. Returns \`201\` with the thumbnail object including all versions.

| Field | Type | Description |
|---|---|---|
| \`comment\` | string, max 1000 | Revision request in plain language, for example "make the object orange". Uses the AI. When the image was uploaded, it can only change the headline |
| \`headline\` | string, max 200 | New headline text on the image |
| \`template\` | string | ID of another template |
| \`image\` | file or base64 string | Your own image, replaces the current picture |
| \`generate\` | boolean | \`true\` draws a new AI illustration, also in place of an uploaded image. Not together with \`image\` |
| \`from\` | number | Optional. Version number to start from, default the latest version |

### GET /api/thumbnails

All thumbnails with their versions, newest first.

### GET /api/thumbnails/{id}

One thumbnail with all of its versions.

### GET /api/thumbnails/{id}/versions/{version}/image

Image file. Query \`format\`: \`webp\` (default), \`png\`, or \`jpeg\`.

### DELETE /api/thumbnails/{id}

Deletes a thumbnail and all of its versions. This cannot be undone.

### GET /api/templates

All templates, so your system can let its users choose one. Send the chosen \`id\` as \`template\` when creating a thumbnail.

| Query | Description |
|---|---|
| \`brand\` | Optional brand ID. Samples use its colors, fonts, and logo. Default the default brand |
| \`previews\` | \`true\` adds \`preview\`: the sample image as a data URL that works directly in \`<img src>\`. Default \`false\` |

| Field | Description |
|---|---|
| \`id\`, \`name\`, \`description\` | ID to send, display name, and layout |
| \`best_for\` | What the template suits |
| \`uses_ai\` | \`true\`: shows a picture, an AI illustration or your own \`image\` without AI. \`false\`: text only |
| \`image\` | Space for the picture in pixels, \`{"width": 920, "height": 316}\`, or \`null\` for text only. Other shapes are cropped to fit |
| \`is_default\` | Used by this brand when the request has no \`template\` |
| \`preview_url\` | Sample image, requires the key |
| \`preview\` | Sample image as a data URL, only with \`previews=true\` |

Call it from your server and cache the result; with \`previews=true\` the first call can take several seconds. Colors come from the brand, see \`GET /api/brands\`.

\`\`\`bash
curl "${base}/api/templates?brand=${fallback.id}&previews=true" -H "Authorization: Bearer $THUMBNAIL_API_KEY"
\`\`\`

### GET /api/templates/{id}/preview

Sample image of the template (WebP). Query \`brand\`: brand ID, default the default brand.

### POST /api/templates/{id}/preview

Sample image of the template (WebP) with an unsaved brand object as the body. Only \`name\` is required.

### GET /api/fonts

List of fonts: \`id\` and \`name\`.

### GET /api/brands

All brands.

### GET /api/brands/{id}

One brand.

### POST /api/brands

Creates a brand. Required: \`id\` (lowercase letters, digits, hyphens, max 40) and \`name\`. The other fields in the "Brand fields" table are optional. Returns \`409\` if the ID is taken.

### PATCH /api/brands/{id}

Updates some of the brand fields.

### DELETE /api/brands/{id}

Deletes a brand. The default brand cannot be deleted.

### POST /api/brands/extract

Body \`{"url": "example.com"}\`. Reads colors, fonts, corner radius, name, and logo from a public site. The result is in \`data.design\` and is **not saved**; send it to \`POST /api/brands\` with an \`id\` to save it.

### Brand fields

| Field | Value |
|---|---|
| \`name\` | Name shown on the image, max 40 |
| \`url\` | URL text shown on the image, max 60 |
| \`accent\`, \`dark\`, \`light\` | Accent color, dark background, light background, format \`#rrggbb\` |
| \`heading_font\`, \`body_font\` | One of: ${Object.keys(FONTS).map((id) => `\`${id}\``).join(', ')} |
| \`radius\` | Corner radius, integer from 0 to 40 |
| \`logo\`, \`logo_dark\` | Logo for light and dark backgrounds: PNG, JPEG, WebP, or SVG in base64, or \`null\` |
| \`mark\` | When there is no logo: \`text\` (name only) or \`code\` (\`<name />\`) |
| \`illustration_style\` | Illustration style in English, max 300, or \`null\` |
| \`default_template\` | Template used when the request does not specify one |
| \`is_default\` | Boolean, only for saved brands |

## Templates

| ID | Layout | Best for | Picture (AI or your own) |
|---|---|---|---|
${templates.map((item) => `| \`${item.id}\` | ${cell(item.description)} | ${cell(item.best_for)} | ${item.tone ? 'yes' : 'no'} |`).join('\n')}

## Currently saved brands

| ID | Name | Default template |
|---|---|---|
${brands.map((brand) => `| \`${brand.id}\`${brand.is_default ? ' (default)' : ''} | ${cell(brand.name)} | \`${brand.default_template}\` |`).join('\n')}

## Error statuses

| Status | Meaning | Action |
|---|---|---|
| \`400\` | Body is not valid JSON | Fix the request |
| \`401\` | Key is wrong, revoked, or missing | Ask the user to check the key under Integrations |
| \`403\` | Endpoint is for the dashboard only | Do not call it from an integration |
| \`404\` | Thumbnail, version, brand, or endpoint does not exist | Check the ID |
| \`409\` | Conflicts with existing data | Read the \`error\` message |
| \`413\` | Body is larger than 15 MB, or 6 MB for brands | Use a smaller image or logo |
| \`422\` | Invalid field value | Read the \`error\` message, do not retry unchanged |
| \`429\` | The daily AI quota may be used up, resets at 00:00 UTC | Try again later, send your own \`image\`, or use a text-only template |
| \`502\` | The AI service is failing | Wait briefly, then retry at most 3 times |
| \`503\` | Feature is not configured, or the service is restarting | If there is an \`error\` message, report it to the user. Otherwise retry after one minute |

## Example for n8n

1. Create a **Header Auth** credential: Name \`Authorization\`, Value \`Bearer <API_KEY>\`.
2. **HTTP Request** node: \`POST ${base}/api/thumbnails\`, JSON body with \`title\` and optional fields, timeout 120000 ms.
3. **HTTP Request** node: \`GET\` with URL \`${base}{{ $json.data.versions.at(-1).images.jpeg }}\`, same credential, Response Format **File**.
4. Pass the binary file to the target node, for example WordPress, S3, or Google Drive.

To send your own image, set the body of step 2 to **Form-Data**: \`title\` and the optional fields as Form Data, and \`image\` as **n8n Binary File** with the name of the binary field.
`;
}
