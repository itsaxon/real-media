/** Protocol → adapter dispatch. */
import { ApiError } from '../util.mjs';
import { generateArk } from './ark.mjs';
import { generateOpenAi } from './openai.mjs';

export function adapterFor(protocol) {
  switch (protocol) {
    case 'ark-images':
      return generateArk;
    case 'openai-images':
      return generateOpenAi;
    default:
      throw new ApiError('BAD_REQUEST', `不支持的协议：${protocol}`, 400);
  }
}