# Check Images, Video and Audio

Use this to know what a media file shows or sounds like: checking a result against the request, comparing takes, describing an upload, finding a defect.

1. Get the asset ID: from the run (`cs_gen_get`), the project update of an upload, or `cs_asset_list`.
2. For video and audio start with `cs_media_inspect`: length, size, frame rate, loudness, and the silent, black and frozen spans and scene cuts of the first 900 s. Its warnings name likely defects. For an image it gives the size and any generation settings stored in the file.
3. Look with `cs_media_view`.
   - Image: the preview is enough for composition and obvious faults. Use `detail` `full`, or `region` to enlarge a part, for hands, faces, text and fine texture.
   - Video: the default shows 6 frames spread over the clip. To check motion or one moment, give `times` (up to 12), or `start` and `end` with `count`; put times around a cut or a span the inspection named.
   - Sound: an audio asset, or a video with `audio` true, comes back as a spectrogram and a waveform. Read them for silence, clipping, abrupt cuts and repetition, not for meaning.
4. Speech: `cs_media_transcribe`, when you have it, returns timed lines for at most 900 s at a time; cover a longer file span by span. The audio goes to the transcription server the user set up. Without that tool, say you cannot read speech.
5. Compare with what was asked: the prompt and values from `cs_gen_get`, the character profile (`cs-characters`), the reference images.
6. Report per asset ID: what you saw (with the time for video), what differs from the request, what you could not check, and how many frames you looked at (frames are samples).
7. Many files or long clips: hand the checking to a helper with `subagent` (asset IDs, what to look for) and keep only its findings. Pictures fill your context; older ones are dropped first.
8. Record verdicts with `cs_review_submit`: per target pass, fail or needs_human; each issue with its root stage.

Stop and ask when:
- The request does not say what counts as good.
- The file cannot be read, or ffmpeg is not installed (the tools say so).

Do not:
- Describe a picture, clip or sound you did not look at.
- Adopt, hold or delete results; that is the user's call (`cs-organise-assets` files and tags).
- Repeat a view with the same arguments; change the times, the span or the region.
