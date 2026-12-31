import { formKey } from './form-key.js';

const OWN = /^text:/;

describe('formKey', () => {
  it.each([
    [
      'us_work_authorization',
      [
        'US work authorization',
        'U.S. work authorization',
        'United States work authorization',
        'Work authorization in the US',
        'Authorized to work in the US',
        'Must be authorized to work in the United States.',
        'Legally authorized to work in the U.S.',
        'Legally able to work in the US',
        'Authorization to work in the United States of America',
        'Eligible to work in the USA',
        'Legal right to work in the US',
        'US employment authorization',
        'Proof of eligibility to work in the US',
        'Work authorization in the US required',
        'US work authorization is a condition for your employment in this role.',
      ],
    ],
    [
      'background_check',
      [
        'Background check',
        'A background check',
        'Background screening',
        'Pre-employment background check',
        'Pass a background check',
        'Must be able to pass a background check',
        'Successful completion of a background check',
        'Ability to successfully pass a background screen',
        'Willingness to undergo a background check',
        'Consent to a background check',
        'Submit to a background check',
        'Background check required',
        'Background check results',
      ],
    ],
    [
      'drug_test',
      [
        'Drug test',
        'Drug screen',
        'Drug screening',
        'Drug testing',
        'Pass a pre-employment drug test',
        'Willing to submit to a drug test',
        'Pre-employment drug screening is required',
      ],
    ],
    [
      'drivers_license',
      [
        'Driver’s license',
        "Driver's license",
        'Driverʼs license',
        'Driver＇s license',
        'Drivers’ license',
        'Driver licence',
        'Driving licence',
        'Valid driver’s license',
        'Must have a valid driver’s license',
        'Possession of a current driving license',
      ],
    ],
    [
      'age_18',
      [
        'Must be 18 years or older',
        'At least 18 years of age',
        '18+',
        '18+ years of age',
        '18 or older',
        'Over the age of 18',
        'Minimum age of 18',
        'At least eighteen years of age',
        'Be 18 years of age or older',
      ],
    ],
  ])('takes the usual wordings of %s for one topic', (topic, terms) => {
    expect(terms.map((term) => [term, formKey(term)])).toEqual(terms.map((term) => [term, topic]));
  });

  it.each([
    'Authorized to work in the US without sponsorship',
    'US work authorization without visa support',
    'No visa sponsorship needed',
    'US citizenship',
    'US citizen or permanent resident',
    'Authorized to work in Canada',
    'Authorized to work in the US and Canada',
    'Work authorization',
    'Authorized to work in the US for any employer',
    'Not authorized to work in the US',
    'Security clearance',
    'Criminal background check',
    'No background check',
    'Background check and drug test',
    'Complete background checks',
    'Conduct drug testing',
    'Ability to drug test',
    'Random drug testing',
    'Drug-free workplace',
    'Commercial driver’s license',
    'CDL',
    'Class A driver’s license',
    'Driver’s license or state ID',
    'Ability to obtain a driver’s license',
    'Clean driving record',
    'Driver’s license is not required',
    'Background check…within 30 days',
    '18 months',
    '18 years',
    '18+ years',
    '18 years of experience',
    'Must be 21 years or older',
    '21 years or older',
    'Under 18',
  ])('keeps "%s" under its own words', (term) => {
    expect(formKey(term)).toMatch(OWN);
  });

  it('gives a term outside the topics one key however it is typed', () => {
    expect(formKey('Travel up to 25%')).toBe('text:travel up to 25%');
    expect(formKey('  travel  UP to 25% ')).toBe(formKey('Travel up to 25%'));
    expect(formKey('Bachelor’s degree')).toBe(formKey("bachelor's degree"));
    expect(formKey('Travel up to 50%')).not.toBe(formKey('Travel up to 25%'));
  });
});
