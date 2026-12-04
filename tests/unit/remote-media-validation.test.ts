import { describe, expect, it } from 'vitest';

import {
  extensionForRemoteContentType,
  filenameMatchesRemoteContentType,
  normalizeRemoteContentType,
  remoteMediaValidationFailure,
  RemoteMediaMagicProbe,
} from '../../src/worker/remote-media-validation';

describe('remote media validation for audio', () => {
  it('recognizes supported audio MIME types and preferred extensions', () => {
    const cases: Array<[string, string]> = [
      ['audio/mpeg', '.mp3'],
      ['audio/mp3', '.mp3'],
      ['audio/wav', '.wav'],
      ['audio/x-wav', '.wav'],
      ['audio/wave', '.wav'],
      ['audio/ogg', '.ogg'],
      ['application/ogg', '.ogg'],
      ['audio/opus', '.opus'],
      ['audio/mp4', '.m4a'],
      ['audio/x-m4a', '.m4a'],
      ['audio/m4a', '.m4a'],
      ['audio/aac', '.aac'],
      ['audio/x-aac', '.aac'],
      ['audio/flac', '.flac'],
      ['audio/x-flac', '.flac'],
      ['audio/webm', '.webm'],
      ['audio/aiff', '.aiff'],
      ['audio/x-aiff', '.aiff'],
    ];

    for (const [contentType, expectedExt] of cases) {
      expect(remoteMediaValidationFailure(contentType), contentType).toBeUndefined();
      expect(extensionForRemoteContentType(contentType), contentType).toBe(expectedExt);
    }

    expect(normalizeRemoteContentType('Audio/MPEG; charset=utf-8')).toBe('audio/mpeg');
  });

  it('validates filename extensions against audio MIME types', () => {
    expect(filenameMatchesRemoteContentType('track.mp3', 'audio/mpeg')).toBe(true);
    expect(filenameMatchesRemoteContentType('track.MP3', 'audio/mp3')).toBe(true);
    expect(filenameMatchesRemoteContentType('voice.opus', 'audio/ogg')).toBe(true);
    expect(filenameMatchesRemoteContentType('voice.oga', 'application/ogg')).toBe(true);
    expect(filenameMatchesRemoteContentType('voice.opus', 'audio/opus')).toBe(true);
    expect(filenameMatchesRemoteContentType('score.aif', 'audio/aiff')).toBe(true);
    expect(filenameMatchesRemoteContentType('score.aiff', 'audio/x-aiff')).toBe(true);
    expect(filenameMatchesRemoteContentType('track.wav', 'audio/mpeg')).toBe(false);
    expect(filenameMatchesRemoteContentType('track.mp4', 'audio/mp4')).toBe(false);
    expect(filenameMatchesRemoteContentType('track', 'audio/flac')).toBe(true);
  });

  it('validates audio magic signatures and chunk boundaries', () => {
    const validCases: Array<{ contentType: string; bytes: number[]; canValidateAt: number }> = [
      { contentType: 'audio/mpeg', bytes: [...Buffer.from('ID3'), 0x04, 0x00], canValidateAt: 3 },
      { contentType: 'audio/mpeg', bytes: [0xff, 0xfb, 0x90, 0x64], canValidateAt: 3 },
      { contentType: 'audio/mp3', bytes: [0xff, 0xf3, 0x48, 0x00], canValidateAt: 3 },
      { contentType: 'audio/wav', bytes: [...Buffer.from('RIFF0000WAVE')], canValidateAt: 12 },
      { contentType: 'audio/x-wav', bytes: [...Buffer.from('RIFF0000WAVE')], canValidateAt: 12 },
      { contentType: 'audio/wave', bytes: [...Buffer.from('RIFF0000WAVE')], canValidateAt: 12 },
      { contentType: 'audio/ogg', bytes: [...Buffer.from('OggS'), 0x00], canValidateAt: 4 },
      { contentType: 'application/ogg', bytes: [...Buffer.from('OggS'), 0x00], canValidateAt: 4 },
      { contentType: 'audio/opus', bytes: [...Buffer.from('OggS'), 0x00], canValidateAt: 4 },
      { contentType: 'audio/mp4', bytes: [0, 0, 0, 24, ...Buffer.from('ftypM4A ')], canValidateAt: 12 },
      { contentType: 'audio/x-m4a', bytes: [0, 0, 0, 24, ...Buffer.from('ftypM4A ')], canValidateAt: 12 },
      { contentType: 'audio/m4a', bytes: [0, 0, 0, 24, ...Buffer.from('ftypisom')], canValidateAt: 12 },
      { contentType: 'audio/aac', bytes: [0xff, 0xf1, 0x50, 0x80], canValidateAt: 12 },
      { contentType: 'audio/x-aac', bytes: [0, 0, 0, 24, ...Buffer.from('ftypmp42')], canValidateAt: 12 },
      { contentType: 'audio/aac', bytes: [...Buffer.from('ID3'), 0x03, 0x00], canValidateAt: 12 },
      { contentType: 'audio/flac', bytes: [...Buffer.from('fLaC'), 0x00], canValidateAt: 4 },
      { contentType: 'audio/x-flac', bytes: [...Buffer.from('fLaC'), 0x00], canValidateAt: 4 },
      { contentType: 'audio/webm', bytes: [0x1a, 0x45, 0xdf, 0xa3, 0x01], canValidateAt: 4 },
      { contentType: 'audio/aiff', bytes: [...Buffer.from('FORM0000AIFF')], canValidateAt: 12 },
      { contentType: 'audio/x-aiff', bytes: [...Buffer.from('FORM0000AIFC')], canValidateAt: 12 },
    ];

    for (const entry of validCases) {
      const probe = new RemoteMediaMagicProbe();
      probe.add(Uint8Array.from(entry.bytes));
      expect(probe.matches(entry.contentType), entry.contentType).toBe(true);
      expect(probe.canValidate(entry.contentType), entry.contentType).toBe(
        entry.bytes.length >= entry.canValidateAt,
      );
    }

    // Streaming a 2-byte chunk for ID3 MP3 must not fail before the 3rd byte arrives.
    const id3Probe = new RemoteMediaMagicProbe();
    id3Probe.add(Buffer.from('ID'));
    expect(id3Probe.canValidate('audio/mpeg')).toBe(false);
    id3Probe.add(Buffer.from('3\x04\x00'));
    expect(id3Probe.canValidate('audio/mpeg')).toBe(true);
    expect(id3Probe.matches('audio/mpeg')).toBe(true);

    // JPEG sync bytes (0xff 0xd8) must not match raw MPEG audio or ADTS AAC sync.
    const jpegProbe = new RemoteMediaMagicProbe();
    jpegProbe.add(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
    expect(jpegProbe.matches('audio/mpeg')).toBe(false);
    expect(jpegProbe.matches('audio/aac')).toBe(false);

    // RIFF WEBP must not match audio/wav.
    const webpProbe = new RemoteMediaMagicProbe();
    webpProbe.add(Buffer.from('RIFF0000WEBP'));
    expect(webpProbe.matches('audio/wav')).toBe(false);
  });
});
