#!/usr/bin/env bash
# test/fixtures/media/make.sh — makes the small real media files test/proof.test.mjs checks by
# their leading bytes. Run by hand from this folder (needs ffmpeg, cwebp and macOS sips); not run by
# `node --test`. Each file is one 16x16 frame of one colour.
set -eu
cd "$(dirname "$0")"
ffmpeg -loglevel error -y -f lavfi -i color=c=red:s=16x16:d=1 -frames:v 1 shot.png
ffmpeg -loglevel error -y -i shot.png shot.jpg
ffmpeg -loglevel error -y -i shot.png shot.gif
cwebp -quiet shot.png -o shot.webp
sips -s format heic shot.png --out shot.heic >/dev/null
ffmpeg -loglevel error -y -f lavfi -i color=c=blue:s=16x16:d=0.2:r=5 -pix_fmt yuv420p clip.mp4
ffmpeg -loglevel error -y -f lavfi -i color=c=blue:s=16x16:d=0.2:r=5 -pix_fmt yuv420p -f mov clip.mov
ffmpeg -loglevel error -y -f lavfi -i color=c=blue:s=16x16:d=0.2:r=5 -c:v libvpx-vp9 clip.webm
printf 'not an image\n' > text.png
ls -l
