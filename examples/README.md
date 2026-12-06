# Example workflows

Import one in n8n with **Workflows → Import from File**, then pick your Vector bot credential in each Vector node and fill in the voice channel.

| File | What it does | Uses |
|---|---|---|
| `bot-tv.json` | `/tv <link>` plays a video in a voice channel as the bot's camera, picture and sound | Voice → Play Video |
| `radio-with-visualizer.json` | Every evening at 8: downloads a WAV, joins the radio channel, starts the MilkDrop-style visualizer and plays the show in stereo at 160 kbit/s | Voice → Join, Visualizer, Speak (Stereo, Bitrate), Control Call |
| `own-file-server.json` | Uploads files through your own Blossom server first, with Vector's servers as the fallback | Advanced → File Servers |

Play Video, Visualizer and Show Picture need ffmpeg on the n8n host and a vector-sdk-js with video (0.2 or newer).
