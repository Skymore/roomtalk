import express, { type RequestHandler } from 'express';
import { DEFAULT_CODE_AGENT_MODEL_GATEWAY_BASE_PATH } from '../services/codeAgentModelGateway';
import { PERSONAL_COMPUTER_API_PATH, PERSONAL_COMPUTER_USER_API_PATH } from '../services/personalAgentComputer';
import { PERSONAL_FILES_API_PATH } from '../services/personalAgentFiles';
import { PERSONAL_RESULT_API_PATH } from '../services/personalAgentResults';
import { CODE_AGENT_STATIC_PUBLISH_API_PATH } from '../services/publishedStaticSite';

const defaultJson = express.json();
// A 256 KiB text file can expand sixfold in JSON. ComputerService checks the decoded UTF-8 bytes.
const computerJson = express.json({ limit: '2mb' });

export const parseRequestJson: RequestHandler = (req, res, next) => {
  const { method, path } = req;
  // These routes install their own body parsers.
  if (path === DEFAULT_CODE_AGENT_MODEL_GATEWAY_BASE_PATH || path.startsWith(`${DEFAULT_CODE_AGENT_MODEL_GATEWAY_BASE_PATH}/`)
    || path === CODE_AGENT_STATIC_PUBLISH_API_PATH || path.startsWith(`${CODE_AGENT_STATIC_PUBLISH_API_PATH}/`)
    || path === PERSONAL_RESULT_API_PATH || path === PERSONAL_FILES_API_PATH) {
    return next();
  }
  if ((method === 'POST' && path === PERSONAL_COMPUTER_USER_API_PATH)
    || (method === 'PATCH' && path === PERSONAL_COMPUTER_API_PATH)) {
    return computerJson(req, res, next);
  }
  return defaultJson(req, res, next);
};
