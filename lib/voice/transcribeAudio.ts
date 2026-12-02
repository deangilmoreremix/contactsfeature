import { toFile } from "openai";
import { openai } from "../core/openaiClient";
import { logger } from "../core/logger";

/**
 * Transcribes a base64 audio input.
 */
export async function transcribeAudio(base64: string): Promise<string> {
  logger.info("Transcribing audio");

  const buffer = Buffer.from(base64, "base64");

  const transcript = await openai.audio.transcriptions.create({
    file: await toFile(buffer, "audio.webm"),
    model: "gpt-4o-transcribe"
  });

  return transcript.text;
}
