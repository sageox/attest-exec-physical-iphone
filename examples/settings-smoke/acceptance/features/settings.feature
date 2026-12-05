Feature: Settings on a real iPhone

  Scenario: Riley opens Settings and finds General
    Given Riley has the test iPhone ready
    When Riley opens Settings
    Then Riley sees General in Settings
