import { errorText } from '../shared/error-text';
import { HttpErrorResponse } from '@angular/common/http';
import {} from './settings-api';

describe('errorText', () => {
  it.each([
    [{ status: 400, error: { message: 'A provider with that name exists' } }, /^A provider with/],
    [{ status: 403, error: { error: 'csrf' } }, /403.*csrf/],
    [{ status: 502, error: '<html>Bad gateway</html>' }, /502/],
    [{ status: 0, error: new ProgressEvent('error') }, /could not be reached/],
  ])('a failed request %# says what went wrong', (init, expected) => {
    expect(errorText(new HttpErrorResponse(init))).toMatch(expected);
  });

  it('keeps the message of any other error', () => {
    expect(errorText(new Error('Input price: enter an amount'))).toBe(
      'Input price: enter an amount',
    );
  });
});
